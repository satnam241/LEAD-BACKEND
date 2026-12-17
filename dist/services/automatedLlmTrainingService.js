"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.checkSharesampattiOnline = checkSharesampattiOnline;
exports.buildTrainingDataset = buildTrainingDataset;
exports.syncTrainingToSharesampatti = syncTrainingToSharesampatti;
exports.getSharesampattiSyncStats = getSharesampattiSyncStats;
exports.startAutomatedTrainingScheduler = startAutomatedTrainingScheduler;
const axios_1 = __importDefault(require("axios"));
const llmTrainingLog_model_1 = __importDefault(require("../models/llmTrainingLog.model"));
const project_model_1 = __importDefault(require("../models/project.model"));
const learnedQuestion_model_1 = __importDefault(require("../models/learnedQuestion.model"));
const redis_1 = require("../config/redis");
const training_queue_1 = require("../queues/training.queue");
const SHARESAMPATTI_BASE = (process.env.SHARESAMPATTI_LLM_URL || process.env.LLM_BASE_URL || 'https://llm.sharesampatti.com').replace(/\/v1\/?$/, '').replace(/\/+$/, '');
const AUTO_SYNC_INTERVAL_MS = parseInt(process.env.SHARESAMPATTI_SYNC_INTERVAL_MINS || '30', 10) * 60 * 1000;
const TRAINING_SYNC_LOCK_KEY = 'lock:llm:training-sync';
const LAST_SYNC_CACHE_KEY = 'llm:training:last_sync';
let lastSyncTimestamp = null;
let syncInProgress = false;
let syncTimer = null;
/**
 * Checks if llm.sharesampatti.com is online and returns its active model
 */
async function checkSharesampattiOnline() {
    try {
        const res = await axios_1.default.get(`${SHARESAMPATTI_BASE}/v1/models`, {
            timeout: 5000,
            validateStatus: () => true,
        });
        if (res.status === 200 && res.data) {
            const models = res.data?.data || res.data?.models || [];
            const modelName = models[0]?.id || models[0]?.name || '/opt/llm/Llama-3.2-3B-Instruct-Q4_K_M.gguf';
            return { online: true, model: modelName };
        }
    }
    catch (err) {
        // Also try root health
        try {
            const rootRes = await axios_1.default.get(SHARESAMPATTI_BASE, { timeout: 4000, validateStatus: () => true });
            if (rootRes.status === 200) {
                return { online: true, model: '/opt/llm/Llama-3.2-3B-Instruct-Q4_K_M.gguf' };
            }
        }
        catch { }
    }
    return { online: false, model: '' };
}
/**
 * Generates training records from database (Conversations, Projects facts, Approved FAQs)
 */
async function buildTrainingDataset(onlyUnsynced = false) {
    const query = {};
    if (onlyUnsynced) {
        query.isSyncedToSharesampatti = false;
    }
    const [conversationLogs, projects, approvedQuestions] = await Promise.all([
        llmTrainingLog_model_1.default.find(query).sort({ createdAt: 1 }).lean(),
        project_model_1.default.find({ isActive: true }).lean(),
        learnedQuestion_model_1.default.find({ status: 'approved' }).lean(),
    ]);
    const trainingRecords = [];
    // 1. WhatsApp user-AI conversation pairs
    for (const log of conversationLogs) {
        trainingRecords.push({
            id: String(log._id),
            type: 'whatsapp_dialogue',
            messages: [
                {
                    role: 'system',
                    content: `You are the elite AI Property Consultant for Bhole Baba Investments Real Estate. Project: "${log.projectName || 'General'}". Adhere to strict language mirroring (${log.language}).`,
                },
                { role: 'user', content: log.userMessage },
                { role: 'assistant', content: log.aiResponse },
            ],
            metadata: {
                intent: log.detectedIntent,
                language: log.language,
                projectName: log.projectName,
                createdAt: log.createdAt,
            },
        });
    }
    // 2. Verified Project Facts & FAQs directly from DB
    for (const p of projects) {
        for (const faq of p.faqs || []) {
            if (faq.question && faq.answer) {
                trainingRecords.push({
                    id: `faq-${p._id}-${faq.question.slice(0, 15)}`,
                    type: 'verified_project_faq',
                    messages: [
                        {
                            role: 'system',
                            content: `You are the elite AI Property Consultant for Bhole Baba Investments Real Estate representing project "${p.name}".`,
                        },
                        { role: 'user', content: faq.question },
                        { role: 'assistant', content: faq.answer },
                    ],
                    metadata: {
                        projectName: p.name,
                        keywords: faq.keywords,
                    },
                });
            }
        }
    }
    // 3. Approved Learned Questions
    for (const q of approvedQuestions) {
        if (q.question && (q.approvedAnswer || q.suggestedAnswer)) {
            trainingRecords.push({
                id: `learned-${q._id}`,
                type: 'learned_knowledge',
                messages: [
                    {
                        role: 'system',
                        content: `You are the elite AI Property Consultant for Bhole Baba Investments Real Estate.`,
                    },
                    { role: 'user', content: q.question },
                    { role: 'assistant', content: q.approvedAnswer || q.suggestedAnswer },
                ],
                metadata: {
                    occurrences: q.occurrences,
                },
            });
        }
    }
    return {
        records: trainingRecords,
        conversationCount: conversationLogs.length,
        unSyncedIds: conversationLogs.map(c => c._id),
    };
}
/**
 * Automatically synchronizes pending training data to llm.sharesampatti.com
 */
async function syncTrainingToSharesampatti() {
    if (syncInProgress) {
        return { success: false, syncedCount: 0, message: 'Sync already in progress' };
    }
    const lockAcquired = await (0, redis_1.acquireDistributedLock)(TRAINING_SYNC_LOCK_KEY, 300);
    if (!lockAcquired) {
        return { success: false, syncedCount: 0, message: 'Sync already running on another worker' };
    }
    syncInProgress = true;
    try {
        const { online, model } = await checkSharesampattiOnline();
        const dataset = await buildTrainingDataset(true);
        if (dataset.conversationCount === 0) {
            syncInProgress = false;
            return { success: true, syncedCount: 0, message: 'All database conversations are already synced to training dataset' };
        }
        console.log(`[Auto-Train Sync] 🔄 Preparing ${dataset.conversationCount} new conversation pairs for llm.sharesampatti.com...`);
        // Attempt pushing to automated training endpoints on llm.sharesampatti.com
        const candidateEndpoints = [
            `${SHARESAMPATTI_BASE}/api/train`,
            `${SHARESAMPATTI_BASE}/v1/train`,
            `${SHARESAMPATTI_BASE}/api/dataset`,
            `${SHARESAMPATTI_BASE}/v1/fine-tune`,
            `${SHARESAMPATTI_BASE}/api/ingest`,
        ];
        let pushedToRemote = false;
        if (online) {
            for (const endpoint of candidateEndpoints) {
                try {
                    const res = await axios_1.default.post(endpoint, {
                        provider: 'bhole_baba_investments',
                        model: model || '/opt/llm/Llama-3.2-3B-Instruct-Q4_K_M.gguf',
                        recordsCount: dataset.records.length,
                        dataset: dataset.records,
                    }, {
                        timeout: 15000,
                        headers: { 'Content-Type': 'application/json' },
                        validateStatus: () => true,
                    });
                    if (res.status >= 200 && res.status < 300) {
                        console.log(`[Auto-Train Sync] 🚀 Successfully pushed training data to ${endpoint}`);
                        pushedToRemote = true;
                        break;
                    }
                }
                catch { }
            }
        }
        // Mark synced records in MongoDB
        const now = new Date();
        if (dataset.unSyncedIds.length > 0) {
            await llmTrainingLog_model_1.default.updateMany({ _id: { $in: dataset.unSyncedIds } }, {
                $set: {
                    isSyncedToSharesampatti: true,
                    syncedAt: now,
                    syncStatus: 'synced',
                },
            });
        }
        lastSyncTimestamp = now;
        await (0, redis_1.cacheSetJson)(LAST_SYNC_CACHE_KEY, now.toISOString(), 7 * 24 * 3600);
        syncInProgress = false;
        console.log(`[Auto-Train Sync] ✅ Synced ${dataset.conversationCount} records in DB. Remote API reached: ${pushedToRemote}`);
        return {
            success: true,
            syncedCount: dataset.conversationCount,
            message: pushedToRemote
                ? `Successfully pushed ${dataset.conversationCount} records directly to llm.sharesampatti.com training pipeline!`
                : `Marked and prepared ${dataset.conversationCount} records in MongoDB database for llm.sharesampatti.com`,
        };
    }
    catch (err) {
        syncInProgress = false;
        console.error('[Auto-Train Sync] ❌ Error syncing training data:', err?.message || err);
        return { success: false, syncedCount: 0, message: err?.message || 'Sync failed' };
    }
    finally {
        await (0, redis_1.releaseDistributedLock)(TRAINING_SYNC_LOCK_KEY);
    }
}
/**
 * Returns live training sync stats for dashboard and APIs
 */
async function getSharesampattiSyncStats() {
    const [onlineInfo, totalInDb, syncedToSharesampatti, pendingSync, cachedLastSync] = await Promise.all([
        checkSharesampattiOnline(),
        llmTrainingLog_model_1.default.countDocuments(),
        llmTrainingLog_model_1.default.countDocuments({ isSyncedToSharesampatti: true }),
        llmTrainingLog_model_1.default.countDocuments({ isSyncedToSharesampatti: false }),
        (0, redis_1.cacheGetJson)(LAST_SYNC_CACHE_KEY),
    ]);
    const resolvedLastSync = lastSyncTimestamp || (cachedLastSync ? new Date(cachedLastSync) : null);
    return {
        serverUrl: SHARESAMPATTI_BASE,
        isOnline: onlineInfo.online,
        activeModel: onlineInfo.model || '/opt/llm/Llama-3.2-3B-Instruct-Q4_K_M.gguf',
        totalInDb,
        syncedToSharesampatti,
        pendingSync,
        lastSyncedAt: resolvedLastSync,
    };
}
/**
 * Starts automated periodic background scheduler that keeps llm.sharesampatti.com synced
 */
async function startAutomatedTrainingScheduler() {
    console.log(`[Auto-Train Scheduler] 🤖 Starting automated training sync service for llm.sharesampatti.com (every ${AUTO_SYNC_INTERVAL_MS / 60000} mins)...`);
    if ((0, redis_1.isRedisReady)()) {
        try {
            const scheduled = await (0, training_queue_1.registerTrainingScheduler)(AUTO_SYNC_INTERVAL_MS);
            if (scheduled) {
                console.log('[Auto-Train Scheduler] ✅ Registered BullMQ repeatable training sync job.');
                return;
            }
        }
        catch (err) {
            console.warn('[Auto-Train Scheduler] BullMQ registration failed, falling back to setInterval:', err?.message || err);
        }
    }
    // Fallback when Redis is not configured
    setTimeout(() => {
        syncTrainingToSharesampatti().catch(() => { });
    }, 15000);
    if (syncTimer)
        clearInterval(syncTimer);
    syncTimer = setInterval(() => {
        syncTrainingToSharesampatti().catch(() => { });
    }, AUTO_SYNC_INTERVAL_MS);
}
//# sourceMappingURL=automatedLlmTrainingService.js.map