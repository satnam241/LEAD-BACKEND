import type { Server as HttpServer } from 'http';
import { Server as SocketIOServer, Socket } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import Redis from 'ioredis';
import jwt from 'jsonwebtoken';
import Admin from '../models/admin.model';
import Tenant from '../models/tenant.model';
import { isRedisReady, parseRedisOptions } from '../config/redis';
import { getCorsOriginDelegate } from '../middleware/security.middleware';

const JWT_SECRET = process.env.JWT_SECRET || 'supersecret';

let io: SocketIOServer | null = null;
let pubClient: Redis | null = null;
let subClient: Redis | null = null;

interface SocketUserData {
  adminId?: string;
  tenantId: string;
  role?: string;
  email?: string;
}

export async function initRealtimeSocket(httpServer: HttpServer): Promise<SocketIOServer> {
  if (io) return io;

  io = new SocketIOServer(httpServer, {
    cors: {
      origin: getCorsOriginDelegate(),
      credentials: true,
      methods: ['GET', 'POST'],
    },
    transports: ['websocket', 'polling'],
  });

  // Attach Redis Pub/Sub adapter when Redis is ready for horizontal scale
  if (isRedisReady()) {
    const opts = parseRedisOptions();
    if (opts) {
      try {
        pubClient = new Redis({ ...opts, maxRetriesPerRequest: null, lazyConnect: true });
        subClient = pubClient.duplicate();
        await Promise.all([pubClient.connect(), subClient.connect()]);
        io.adapter(createAdapter(pubClient, subClient));
        console.log('[Socket.IO] ✅ Redis adapter attached');
      } catch (err: any) {
        console.warn('[Socket.IO] ⚠️ Redis adapter failed, using in-memory adapter:', err?.message || err);
      }
    }
  }

  io.use(async (socket, next) => {
    try {
      const rawToken =
        (socket.handshake.auth?.token as string | undefined) ||
        (socket.handshake.headers?.authorization as string | undefined)?.replace(/^Bearer\s+/i, '');

      if (!rawToken) {
        return next(new Error('Unauthorized: Missing token'));
      }

      const decoded = jwt.verify(rawToken, JWT_SECRET) as any;
      const allowedRoles = ['admin', 'super_admin', 'tenant_admin', 'team_member'];
      if (!allowedRoles.includes(decoded.role)) {
        return next(new Error('Forbidden'));
      }

      const adminId = decoded.userId || decoded.id;
      let tenantId = decoded.tenantId ? String(decoded.tenantId) : '';

      if (!tenantId && adminId) {
        const adminDoc = await Admin.findById(adminId).select('tenantId').lean();
        if (adminDoc?.tenantId) {
          tenantId = adminDoc.tenantId.toString();
        } else if (decoded.role === 'super_admin') {
          const master = await Tenant.findOne({ isMaster: true }).select('_id').lean();
          if (master) tenantId = master._id.toString();
        }
      }

      (socket.data as SocketUserData) = {
        adminId: adminId ? String(adminId) : undefined,
        tenantId: tenantId || 'master',
        role: decoded.role,
        email: decoded.email,
      };
      next();
    } catch {
      next(new Error('Unauthorized: Invalid token'));
    }
  });

  io.on('connection', (socket: Socket) => {
    const user = socket.data as SocketUserData;
    const tenantRoom = `tenant:${user.tenantId}`;
    socket.join(tenantRoom);
    if (user.adminId) {
      socket.join(`admin:${user.adminId}`);
    }
    console.log(`[Socket.IO] 🔌 Connected: ${user.email || user.adminId || socket.id} -> ${tenantRoom}`);
  });

  return io;
}

export function emitToTenant(tenantId: string | null | undefined, event: string, payload: unknown): void {
  if (!io) return;
  const room = `tenant:${tenantId || 'master'}`;
  io.to(room).emit(event, payload);
}

export function emitToAll(event: string, payload: unknown): void {
  if (!io) return;
  io.emit(event, payload);
}

export async function closeRealtimeSocket(): Promise<void> {
  if (io) {
    await new Promise<void>((resolve) => io!.close(() => resolve()));
    io = null;
  }
  await Promise.allSettled([
    pubClient ? pubClient.quit() : Promise.resolve(),
    subClient ? subClient.quit() : Promise.resolve(),
  ]);
  pubClient = null;
  subClient = null;
}
