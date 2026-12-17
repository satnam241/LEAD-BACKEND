"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.initRealtimeSocket = initRealtimeSocket;
exports.emitToTenant = emitToTenant;
exports.emitToAll = emitToAll;
exports.closeRealtimeSocket = closeRealtimeSocket;
const socket_io_1 = require("socket.io");
const redis_adapter_1 = require("@socket.io/redis-adapter");
const ioredis_1 = __importDefault(require("ioredis"));
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const admin_model_1 = __importDefault(require("../models/admin.model"));
const tenant_model_1 = __importDefault(require("../models/tenant.model"));
const redis_1 = require("../config/redis");
const security_middleware_1 = require("../middleware/security.middleware");
const JWT_SECRET = process.env.JWT_SECRET || 'supersecret';
let io = null;
let pubClient = null;
let subClient = null;
async function initRealtimeSocket(httpServer) {
    if (io)
        return io;
    io = new socket_io_1.Server(httpServer, {
        cors: {
            origin: (0, security_middleware_1.getCorsOriginDelegate)(),
            credentials: true,
            methods: ['GET', 'POST'],
        },
        transports: ['websocket', 'polling'],
    });
    // Attach Redis Pub/Sub adapter when Redis is ready for horizontal scale
    if ((0, redis_1.isRedisReady)()) {
        const opts = (0, redis_1.parseRedisOptions)();
        if (opts) {
            try {
                pubClient = new ioredis_1.default({ ...opts, maxRetriesPerRequest: null, lazyConnect: true });
                subClient = pubClient.duplicate();
                await Promise.all([pubClient.connect(), subClient.connect()]);
                io.adapter((0, redis_adapter_1.createAdapter)(pubClient, subClient));
                console.log('[Socket.IO] ✅ Redis adapter attached');
            }
            catch (err) {
                console.warn('[Socket.IO] ⚠️ Redis adapter failed, using in-memory adapter:', err?.message || err);
            }
        }
    }
    io.use(async (socket, next) => {
        try {
            const rawToken = socket.handshake.auth?.token ||
                socket.handshake.headers?.authorization?.replace(/^Bearer\s+/i, '');
            if (!rawToken) {
                return next(new Error('Unauthorized: Missing token'));
            }
            const decoded = jsonwebtoken_1.default.verify(rawToken, JWT_SECRET);
            const allowedRoles = ['admin', 'super_admin', 'tenant_admin', 'team_member'];
            if (!allowedRoles.includes(decoded.role)) {
                return next(new Error('Forbidden'));
            }
            const adminId = decoded.userId || decoded.id;
            let tenantId = decoded.tenantId ? String(decoded.tenantId) : '';
            if (!tenantId && adminId) {
                const adminDoc = await admin_model_1.default.findById(adminId).select('tenantId').lean();
                if (adminDoc?.tenantId) {
                    tenantId = adminDoc.tenantId.toString();
                }
                else if (decoded.role === 'super_admin') {
                    const master = await tenant_model_1.default.findOne({ isMaster: true }).select('_id').lean();
                    if (master)
                        tenantId = master._id.toString();
                }
            }
            socket.data = {
                adminId: adminId ? String(adminId) : undefined,
                tenantId: tenantId || 'master',
                role: decoded.role,
                email: decoded.email,
            };
            next();
        }
        catch {
            next(new Error('Unauthorized: Invalid token'));
        }
    });
    io.on('connection', (socket) => {
        const user = socket.data;
        const tenantRoom = `tenant:${user.tenantId}`;
        socket.join(tenantRoom);
        if (user.adminId) {
            socket.join(`admin:${user.adminId}`);
        }
        console.log(`[Socket.IO] 🔌 Connected: ${user.email || user.adminId || socket.id} -> ${tenantRoom}`);
    });
    return io;
}
function emitToTenant(tenantId, event, payload) {
    if (!io)
        return;
    const room = `tenant:${tenantId || 'master'}`;
    io.to(room).emit(event, payload);
}
function emitToAll(event, payload) {
    if (!io)
        return;
    io.emit(event, payload);
}
async function closeRealtimeSocket() {
    if (io) {
        await new Promise((resolve) => io.close(() => resolve()));
        io = null;
    }
    await Promise.allSettled([
        pubClient ? pubClient.quit() : Promise.resolve(),
        subClient ? subClient.quit() : Promise.resolve(),
    ]);
    pubClient = null;
    subClient = null;
}
//# sourceMappingURL=realtimeService.js.map