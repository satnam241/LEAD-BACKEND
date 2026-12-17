"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
require("dotenv/config");
const express_1 = __importDefault(require("express"));
const http_1 = __importDefault(require("http"));
const cors_1 = __importDefault(require("cors"));
const DB_1 = require("./database/DB");
const redis_1 = require("./config/redis");
const workers_1 = require("./workers");
const realtimeService_1 = require("./services/realtimeService");
const notification_routes_1 = __importDefault(require("./routes/notification.routes"));
//import { startAllJobs } from "./cron-jobs";
const fbWebhook_1 = __importDefault(require("./routes/fbWebhook"));
const whatsappWebhook_1 = __importDefault(require("./routes/whatsappWebhook"));
const leads_route_1 = __importDefault(require("./routes/leads.route"));
const admin_routes_1 = __importDefault(require("./routes/admin.routes"));
const message_routes_1 = __importDefault(require("./routes/message.routes"));
const debug_route_1 = __importDefault(require("./routes/debug.route"));
const activity_routes_1 = __importDefault(require("./routes/activity.routes"));
const followup_routes_1 = __importDefault(require("./routes/followup.routes"));
const google_routes_1 = __importDefault(require("./routes/google.routes"));
const followupNotifier_1 = require("./services/followupNotifier");
const assigneeRoutes_1 = __importDefault(require("./routes/assigneeRoutes"));
const baileysService_1 = require("./services/baileysService");
const chatbotService_1 = require("./services/chatbotService");
const campaign_routes_1 = __importDefault(require("./routes/campaign.routes"));
const template_routes_1 = __importDefault(require("./routes/template.routes"));
const llmService_1 = require("./services/llmService");
const leadInterest_routes_1 = __importDefault(require("./routes/leadInterest.routes"));
const baileys_routes_1 = __importDefault(require("./routes/baileys.routes"));
const botFlow_routes_1 = __importDefault(require("./routes/botFlow.routes"));
const project_routes_1 = __importDefault(require("./routes/project.routes"));
const fbForm_routes_1 = __importDefault(require("./routes/fbForm.routes"));
const aiChat_routes_1 = __importDefault(require("./routes/aiChat.routes"));
const plan_routes_1 = __importDefault(require("./routes/plan.routes"));
const saasAuth_routes_1 = __importDefault(require("./routes/saasAuth.routes"));
const tenantSettings_routes_1 = __importDefault(require("./routes/tenantSettings.routes"));
const superAdmin_routes_1 = __importDefault(require("./routes/superAdmin.routes"));
const automatedLlmTrainingService_1 = require("./services/automatedLlmTrainingService");
const security_middleware_1 = require("./middleware/security.middleware");
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const app = (0, express_1.default)();
// Ensure public/uploads directory exists safely
const uploadsDir = path_1.default.join(process.cwd(), "public", "uploads");
if (!fs_1.default.existsSync(uploadsDir)) {
    fs_1.default.mkdirSync(uploadsDir, { recursive: true });
}
// 🛡️ Security Headers
app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    // Do not restrict X-Frame-Options on uploads so PDF brochure and media previews render smoothly
    if (!req.path.includes("/uploads") && !req.path.endsWith(".pdf")) {
        res.setHeader("X-Frame-Options", "SAMEORIGIN");
    }
    res.setHeader("X-XSS-Protection", "1; mode=block");
    next();
});
// ✅ Enable CORS before static assets & API routes (Strict Whitelist in Prod)
app.use((0, cors_1.default)({
    origin: (0, security_middleware_1.getCorsOriginDelegate)(),
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
}));
const staticOptions = {
    dotfiles: "deny",
    maxAge: "1d",
    setHeaders: (res) => {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    },
};
// ✅ Serve uploads under all path variations so frontend & external previews never 404
app.use("/public/uploads", express_1.default.static(uploadsDir, staticOptions));
app.use("/uploads", express_1.default.static(uploadsDir, staticOptions));
app.use("/api/public/uploads", express_1.default.static(uploadsDir, staticOptions));
app.use("/api/uploads", express_1.default.static(uploadsDir, staticOptions));
app.use("/public", express_1.default.static(path_1.default.join(process.cwd(), "public"), staticOptions));
app.use("/api/public", express_1.default.static(path_1.default.join(process.cwd(), "public"), staticOptions));
app.use(express_1.default.json({ limit: "250mb" }));
app.use(express_1.default.urlencoded({ extended: true, limit: "250mb" }));
// 🛡️ Global NoSQL Injection Sanitizer
app.use(security_middleware_1.noSqlSanitizer);
app.get("/", (_req, res) => {
    res.send("🚀 Facebook Webhook API Live!");
});
app.get(["/health", "/api/health"], (_req, res) => {
    res.status(200).json({
        status: "ok",
        uptime: process.uptime(),
        redis: (0, redis_1.isRedisReady)() ? "connected" : "fallback",
        timestamp: new Date().toISOString(),
    });
});
app.use("/api/webhook", fbWebhook_1.default);
app.use("/api/webhook/twilio", whatsappWebhook_1.default);
app.use("/api/leads", leads_route_1.default);
app.use("/api/admin", admin_routes_1.default);
app.use("/api/messages", message_routes_1.default);
app.use("/api/debug", debug_route_1.default);
app.use("/api/activity", activity_routes_1.default);
app.use("/api/followup", followup_routes_1.default);
app.use("/api/google", google_routes_1.default);
app.use("/api/assignees", assigneeRoutes_1.default);
app.use('/api/campaigns', campaign_routes_1.default);
app.use('/api/templates', template_routes_1.default);
app.use('/api/lead-interest', leadInterest_routes_1.default);
app.use('/api/baileys', baileys_routes_1.default);
app.use('/api/bot-flow', botFlow_routes_1.default);
app.use('/api/projects', project_routes_1.default);
app.use('/api/fb-forms', fbForm_routes_1.default);
app.use('/api/ai-chat', aiChat_routes_1.default);
// 🏢 SaaS Multi-Tenancy Routes
app.use('/api/plans', plan_routes_1.default);
app.use('/api/saas', saasAuth_routes_1.default);
app.use('/api/tenant', tenantSettings_routes_1.default);
app.use('/api/super-admin', superAdmin_routes_1.default);
app.use('/api/notifications', notification_routes_1.default);
// ✅ PROPER SERVER START
const startServer = async () => {
    (0, security_middleware_1.auditSecurityConfig)();
    await (0, DB_1.connectDB)(); // DB ready hone do
    await (0, redis_1.initRedis)(); // Redis & BullMQ connection (graceful fallback if unavailable)
    (0, workers_1.startAllWorkers)();
    const httpServer = http_1.default.createServer(app);
    await (0, realtimeService_1.initRealtimeSocket)(httpServer);
    console.log("EMAIL_GOOGLE_USER:", process.env.EMAIL_GOOGLE_USER);
    console.log("EMAIL_GOOGLE_CLIENT_ID exists:", !!process.env.EMAIL_GOOGLE_CLIENT_ID);
    console.log("EMAIL_GOOGLE_REFRESH_TOKEN exists:", !!process.env.EMAIL_GOOGLE_REFRESH_TOKEN);
    const activeLLM = (0, llmService_1.getActiveLLMClient)();
    console.log(`🤖 AI Engine: Active Provider = ${activeLLM.provider.toUpperCase()} (${activeLLM.model})`);
    (0, chatbotService_1.registerChatbot)();
    (0, baileysService_1.startWhatsApp)();
    (0, baileysService_1.startAllConnectedTenantSessions)().catch(err => console.error('[Baileys] Error starting tenant sessions:', err));
    await (0, followupNotifier_1.startFollowupNotifier)();
    await (0, automatedLlmTrainingService_1.startAutomatedTrainingScheduler)();
    const PORT = process.env.PORT || 4520;
    const server = httpServer.listen(PORT, () => {
        console.log(`🚀 Server running on port ${PORT}`);
    });
    const gracefulShutdown = async (signal) => {
        console.log(`[Server] ${signal} received — shutting down gracefully...`);
        server.close(async () => {
            await (0, realtimeService_1.closeRealtimeSocket)();
            await (0, workers_1.stopAllWorkers)();
            await (0, redis_1.closeRedis)();
            process.exit(0);
        });
        // Force exit after 10s if sockets hang
        setTimeout(() => process.exit(0), 10000).unref();
    };
    process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
    process.on("SIGINT", () => gracefulShutdown("SIGINT"));
};
startServer();
//# sourceMappingURL=server.js.map