"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.LLM_MODEL = exports.LLM_BASE_URL = void 0;
exports.cleanThinkTags = cleanThinkTags;
exports.getGeminiKeyPool = getGeminiKeyPool;
exports.getGeminiPoolStats = getGeminiPoolStats;
exports.getActiveLLMClient = getActiveLLMClient;
exports.getLLMQueueLength = getLLMQueueLength;
exports.isLLMUp = isLLMUp;
exports.askLLM = askLLM;
exports.askLLMSafe = askLLMSafe;
exports.askLLMWithTools = askLLMWithTools;
const openai_1 = __importDefault(require("openai"));
const axios_1 = __importDefault(require("axios"));
const redis_1 = require("../config/redis");
// Clean <think>...</think> tags and XML thinking blocks or markdown fences
function cleanThinkTags(text) {
    if (!text)
        return '';
    return text
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/<think>[\s\S]*/gi, '')
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/```$/i, '')
        .trim();
}
let geminiPool = [];
let currentPoolKeyString = '';
let lastKeyIndex = 0;
/**
 * Initializes or refreshes the Gemini key pool from GEMINI_API_KEYS (comma-separated) or GEMINI_API_KEY
 */
function getGeminiKeyPool() {
    const rawKeys = process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY || '';
    if (rawKeys === currentPoolKeyString && geminiPool.length > 0) {
        return geminiPool;
    }
    // Parse comma or newline separated keys
    const parsed = rawKeys
        .split(/[,\n]+/)
        .map(k => k.trim())
        .filter(k => k.length > 10);
    const uniqueKeys = Array.from(new Set(parsed));
    // Preserve existing statistics if key was already in pool
    const newPool = uniqueKeys.map((key, idx) => {
        const existing = geminiPool.find(p => p.apiKey === key);
        const masked = key.length > 10 ? `${key.slice(0, 6)}...${key.slice(-4)}` : 'key-***';
        return {
            index: idx,
            apiKey: key,
            maskedKey: masked,
            client: new openai_1.default({
                baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/',
                apiKey: key,
                timeout: 30000,
            }),
            chatCount: existing?.chatCount || 0,
            totalRequests: existing?.totalRequests || 0,
            rateLimitCount: existing?.rateLimitCount || 0,
            errorCount: existing?.errorCount || 0,
            lastUsedAt: existing?.lastUsedAt || null,
            cooldownUntil: existing?.cooldownUntil || 0,
        };
    });
    geminiPool = newPool;
    currentPoolKeyString = rawKeys;
    return geminiPool;
}
/**
 * Live diagnostic statistics for Gemini Key Pool
 */
function getGeminiPoolStats() {
    const pool = getGeminiKeyPool();
    const now = Date.now();
    return {
        totalKeys: pool.length,
        activeKeys: pool.filter(k => k.cooldownUntil <= now).length,
        cooldownKeys: pool.filter(k => k.cooldownUntil > now).length,
        totalChatsHandled: pool.reduce((acc, k) => acc + k.chatCount, 0),
        totalRequestsAttempted: pool.reduce((acc, k) => acc + k.totalRequests, 0),
        totalRateLimits: pool.reduce((acc, k) => acc + k.rateLimitCount, 0),
        keys: pool.map(k => ({
            index: k.index + 1,
            maskedKey: k.maskedKey,
            chatCount: k.chatCount,
            totalRequests: k.totalRequests,
            rateLimitCount: k.rateLimitCount,
            errorCount: k.errorCount,
            isCooldown: k.cooldownUntil > now,
            cooldownRemainingSec: k.cooldownUntil > now ? Math.ceil((k.cooldownUntil - now) / 1000) : 0,
            lastUsedAt: k.lastUsedAt,
        })),
    };
}
function getActiveLLMClient() {
    // 1. Google Gemini Key Pool (Multi-key auto-failover, deep Hinglish/English understanding)
    const pool = getGeminiKeyPool();
    if (pool.length > 0) {
        const now = Date.now();
        // Pick first non-cooldown key starting from lastKeyIndex
        let selected = pool.find((k, idx) => idx >= lastKeyIndex && k.cooldownUntil <= now)
            || pool.find(k => k.cooldownUntil <= now);
        // If all keys are in cooldown, pick the one with earliest cooldown expiry
        if (!selected) {
            selected = [...pool].sort((a, b) => a.cooldownUntil - b.cooldownUntil)[0];
        }
        return {
            client: selected.client,
            model: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
            provider: 'gemini',
            keyIndex: selected.index,
            totalKeysInPool: pool.length,
        };
    }
    // 2. OpenAI GPT-4o-mini / GPT-4o
    if (process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.startsWith('sk-')) {
        return {
            client: new openai_1.default({
                baseURL: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
                apiKey: process.env.OPENAI_API_KEY.trim(),
                timeout: 30000,
            }),
            model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
            provider: 'openai',
        };
    }
    // 3. Groq Llama 3.3 70B Versatile
    if (process.env.GROQ_API_KEY && process.env.GROQ_API_KEY.trim()) {
        return {
            client: new openai_1.default({
                baseURL: 'https://api.groq.com/openai/v1',
                apiKey: process.env.GROQ_API_KEY.trim(),
                timeout: 30000,
            }),
            model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
            provider: 'groq',
        };
    }
    // 4. Local Llamafile / llama.cpp or sharesampatti LLM
    const rawBase = (process.env.LLM_BASE_URL || 'https://llm.sharesampatti.com/v1').trim();
    const baseUrl = rawBase.replace(/\/+$/, '').endsWith('/v1')
        ? rawBase.replace(/\/+$/, '')
        : `${rawBase.replace(/\/+$/, '')}/v1`;
    return {
        client: new openai_1.default({
            baseURL: baseUrl,
            apiKey: process.env.OPENAI_API_KEY || 'local-no-key',
            timeout: parseInt(process.env.LLM_TIMEOUT_MS || '60000', 10),
        }),
        model: (process.env.LLM_MODEL || '/opt/llm/Llama-3.2-3B-Instruct-Q4_K_M.gguf').trim(),
        provider: 'local',
    };
}
const RAW_BASE_URL = (process.env.LLM_BASE_URL || 'https://llm.sharesampatti.com/v1').trim();
exports.LLM_BASE_URL = RAW_BASE_URL.replace(/\/+$/, '').endsWith('/v1')
    ? RAW_BASE_URL.replace(/\/+$/, '')
    : `${RAW_BASE_URL.replace(/\/+$/, '')}/v1`;
exports.LLM_MODEL = (process.env.LLM_MODEL || '/opt/llm/Llama-3.2-3B-Instruct-Q4_K_M.gguf').trim();
let activeLLMRequests = 0;
function getLLMQueueLength() {
    return activeLLMRequests;
}
let cachedModelId = null;
/**
 * Health check to verify if the LLM provider is reachable
 */
async function isLLMUp() {
    const active = getActiveLLMClient();
    if (active.provider !== 'local') {
        return true; // Cloud providers (Gemini, OpenAI, Groq) are active
    }
    const rootUrl = RAW_BASE_URL.replace(/\/+$/, '').replace(/\/v1$/, '');
    const authHeaders = process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY !== 'local-no-key'
        ? { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` }
        : {};
    try {
        const res = await axios_1.default.get(`${exports.LLM_BASE_URL}/models`, {
            timeout: 3000,
            headers: authHeaders,
            validateStatus: () => true,
        });
        if (res.status === 200 && res.data) {
            const models = res.data?.data || res.data?.models || [];
            if (models.length > 0 && models[0]?.id) {
                cachedModelId = models[0].id;
            }
            return true;
        }
    }
    catch { }
    try {
        const res = await axios_1.default.get(`${rootUrl}/health`, {
            timeout: 2500,
            headers: authHeaders,
            validateStatus: () => true,
        });
        if (res.status === 200)
            return true;
    }
    catch { }
    try {
        const res = await axios_1.default.get(rootUrl, {
            timeout: 2000,
            headers: authHeaders,
            validateStatus: () => true,
        });
        if (res.status === 200)
            return true;
    }
    catch { }
    return false;
}
/**
 * Calls the active intelligent LLM (Gemini / OpenAI / Groq / Local llamafile)
 */
async function askLLM(messages, options) {
    activeLLMRequests++;
    try {
        return await executeAskLLM(messages, options);
    }
    finally {
        activeLLMRequests = Math.max(0, activeLLMRequests - 1);
    }
}
async function executeAskLLM(messages, options) {
    const active = getActiveLLMClient();
    const requestedMax = options?.maxTokens || parseInt(process.env.LLM_MAX_TOKENS || '400', 10);
    const maxTokens = Math.min(Math.max(requestedMax > 0 ? requestedMax : 400, 64), 1024);
    const temperature = options?.temperature !== undefined ? options.temperature : 0.3;
    // 1. Google Gemini Key Pool (Multi-Key Auto-Failover + Quota Management + Model Fallback)
    const pool = getGeminiKeyPool();
    if (pool.length > 0) {
        const candidateModels = Array.from(new Set([
            process.env.GEMINI_MODEL,
            'gemini-3.5-flash-lite',
            'gemini-flash-lite-latest',
            'gemini-3-flash-preview',
            'gemini-flash-latest',
        ].filter(Boolean)));
        const now = Date.now();
        // Sort keys: available first, then lowest chatCount for fair load distribution
        const sortedPool = [...pool].sort((a, b) => {
            const aCooldown = a.cooldownUntil > now ? 1 : 0;
            const bCooldown = b.cooldownUntil > now ? 1 : 0;
            if (aCooldown !== bCooldown)
                return aCooldown - bCooldown;
            return a.chatCount - b.chatCount;
        });
        for (const keyEntry of sortedPool) {
            // Check Redis-shared cooldown across restarts/workers
            if ((0, redis_1.isRedisReady)()) {
                try {
                    const ttl = await (0, redis_1.getRedisClient)()?.ttl(`llm:gemini:cooldown:${keyEntry.index}`);
                    if (typeof ttl === 'number' && ttl > 0) {
                        keyEntry.cooldownUntil = Math.max(keyEntry.cooldownUntil, Date.now() + ttl * 1000);
                        continue;
                    }
                }
                catch { }
            }
            keyEntry.totalRequests++;
            keyEntry.lastUsedAt = new Date();
            for (const m of candidateModels) {
                try {
                    console.log(`[Gemini Pool] 🤖 Calling Key #${keyEntry.index + 1} (${keyEntry.maskedKey} - ${m}) [Total chats: ${keyEntry.chatCount}]...`);
                    let raw = '';
                    try {
                        const response = await keyEntry.client.chat.completions.create({
                            model: m,
                            messages,
                            max_tokens: maxTokens,
                            temperature,
                        });
                        raw = response.choices?.[0]?.message?.content || '';
                    }
                    catch (sdkErr) {
                        const status = sdkErr?.status || sdkErr?.statusCode || 0;
                        const errMsg = sdkErr?.message || String(sdkErr);
                        if (status === 429 || /rate limit|resource_exhausted|quota|429/i.test(errMsg)) {
                            throw sdkErr;
                        }
                        // Fallback to direct Gemini REST generateContent API
                        console.log(`[Gemini Pool] 🔄 Trying direct REST fallback for ${m} on Key #${keyEntry.index + 1}...`);
                        const sysMsg = messages.find(msg => msg.role === 'system')?.content || '';
                        const chatContents = messages
                            .filter(msg => msg.role !== 'system')
                            .map(msg => ({
                            role: msg.role === 'assistant' ? 'model' : 'user',
                            parts: [{ text: msg.content }],
                        }));
                        if (chatContents.length === 0 && sysMsg) {
                            chatContents.push({ role: 'user', parts: [{ text: 'Hello' }] });
                        }
                        const restRes = await axios_1.default.post(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${keyEntry.apiKey}`, {
                            ...(sysMsg ? { system_instruction: { parts: [{ text: sysMsg }] } } : {}),
                            contents: chatContents,
                            generationConfig: { maxOutputTokens: maxTokens, temperature },
                        }, { timeout: 30000 });
                        raw = restRes.data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
                    }
                    const cleaned = cleanThinkTags(raw);
                    if (cleaned && cleaned.trim()) {
                        keyEntry.chatCount++;
                        lastKeyIndex = (keyEntry.index + 1) % pool.length;
                        console.log(`[Gemini Pool] ✅ Key #${keyEntry.index + 1} (${keyEntry.maskedKey}) generated response via ${m}! (Key Chat Count: ${keyEntry.chatCount})`);
                        return cleaned;
                    }
                }
                catch (geminiErr) {
                    keyEntry.errorCount++;
                    const status = geminiErr?.status || geminiErr?.statusCode || 0;
                    const errMsg = geminiErr?.message || String(geminiErr);
                    const isRateLimit = status === 429 || /rate limit|resource_exhausted|quota|429/i.test(errMsg);
                    if (isRateLimit) {
                        keyEntry.rateLimitCount++;
                        keyEntry.cooldownUntil = Date.now() + 60000; // 60s cooldown
                        if ((0, redis_1.isRedisReady)()) {
                            (0, redis_1.getRedisClient)()?.set(`llm:gemini:cooldown:${keyEntry.index}`, '1', 'EX', 60).catch(() => { });
                        }
                        console.warn(`[Gemini Pool] ⚠️ Key #${keyEntry.index + 1} (${keyEntry.maskedKey}) hit quota limit (429)! Cooldown for 60s. Auto-switching to next key...`);
                        break; // Switch to next key in pool
                    }
                    if (status === 404 || status === 400 || /not found|unsupported|does not exist|invalid argument|publisher model/i.test(errMsg)) {
                        console.warn(`[Gemini Pool] ⚠️ Model "${m}" not accessible on Key #${keyEntry.index + 1} (${errMsg}), trying next candidate model...`);
                        continue;
                    }
                    console.error(`[Gemini Pool] ❌ Key #${keyEntry.index + 1} (${keyEntry.maskedKey}) error (${status}):`, errMsg);
                    continue; // Try next candidate model before giving up key
                }
            }
        }
        console.warn(`[Gemini Pool] ⚠️ All ${pool.length} Gemini key(s) exhausted/cooldown. Attempting fallback providers...`);
    }
    // 2. OpenAI GPT-4o-mini Fallback
    if (process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.startsWith('sk-')) {
        try {
            console.log(`[LLM Service] 🤖 Calling OpenAI (${process.env.OPENAI_MODEL || 'gpt-4o-mini'})...`);
            const client = new openai_1.default({
                baseURL: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
                apiKey: process.env.OPENAI_API_KEY.trim(),
                timeout: 30000,
            });
            const response = await client.chat.completions.create({
                model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
                messages,
                max_tokens: maxTokens,
                temperature,
            });
            const raw = response.choices?.[0]?.message?.content || '';
            const cleaned = cleanThinkTags(raw);
            if (cleaned && cleaned.trim())
                return cleaned;
        }
        catch (openAiErr) {
            console.error('[LLM Service] ❌ OpenAI fallback failed:', openAiErr?.message || openAiErr);
        }
    }
    // 3. Groq Fallback
    if (process.env.GROQ_API_KEY && process.env.GROQ_API_KEY.trim()) {
        try {
            console.log(`[LLM Service] 🤖 Calling Groq (${process.env.GROQ_MODEL || 'llama-3.3-70b-versatile'})...`);
            const client = new openai_1.default({
                baseURL: 'https://api.groq.com/openai/v1',
                apiKey: process.env.GROQ_API_KEY.trim(),
                timeout: 30000,
            });
            const response = await client.chat.completions.create({
                model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
                messages,
                max_tokens: maxTokens,
                temperature,
            });
            const raw = response.choices?.[0]?.message?.content || '';
            const cleaned = cleanThinkTags(raw);
            if (cleaned && cleaned.trim())
                return cleaned;
        }
        catch (groqErr) {
            console.error('[LLM Service] ❌ Groq fallback failed:', groqErr?.message || groqErr);
        }
    }
    // 2. Local Llamafile / llama.cpp fallback or default
    const modelCandidate = cachedModelId || exports.LLM_MODEL;
    const apiKey = process.env.OPENAI_API_KEY;
    const authHeaders = { 'Content-Type': 'application/json' };
    if (apiKey && apiKey !== 'local-no-key') {
        authHeaders['Authorization'] = `Bearer ${apiKey}`;
    }
    const tryLocalChat = async (modelToUse) => {
        // A. Via local OpenAI SDK client
        try {
            const response = await active.client.chat.completions.create({
                model: modelToUse,
                messages,
                max_tokens: maxTokens,
                temperature,
            });
            const raw = response.choices?.[0]?.message?.content || '';
            const cleaned = cleanThinkTags(raw);
            if (cleaned && cleaned.trim()) {
                return cleaned;
            }
        }
        catch (sdkErr) {
            console.warn(`[Local LLM] ⚠️ Local client call with model "${modelToUse}" failed:`, sdkErr?.status || '', sdkErr?.message || sdkErr);
        }
        // B. Direct Axios fallback
        try {
            const res = await axios_1.default.post(`${exports.LLM_BASE_URL}/chat/completions`, {
                model: modelToUse,
                messages,
                max_tokens: maxTokens,
                temperature,
            }, {
                timeout: parseInt(process.env.LLM_TIMEOUT_MS || '60000', 10),
                headers: authHeaders,
            });
            const raw = res.data?.choices?.[0]?.message?.content || '';
            const cleaned = cleanThinkTags(raw);
            if (cleaned && cleaned.trim()) {
                return cleaned;
            }
        }
        catch (axiosErr) {
            const status = axiosErr.response?.status;
            const errorData = axiosErr.response?.data;
            console.error(`[Local LLM] ❌ Direct Axios call to llamafile failed (HTTP ${status}):`, errorData || axiosErr.message);
        }
        return null;
    };
    let result = await tryLocalChat(modelCandidate);
    if (result)
        return result;
    if (modelCandidate !== exports.LLM_MODEL) {
        result = await tryLocalChat(exports.LLM_MODEL);
        if (result)
            return result;
    }
    else if (!modelCandidate.startsWith('/opt/llm/')) {
        result = await tryLocalChat(`/opt/llm/${modelCandidate}`);
        if (result)
            return result;
    }
    return '';
}
/**
 * Safe LLM call with fallback on error or offline model server
 */
async function askLLMSafe(messages, fallbackText, options) {
    try {
        const result = await askLLM(messages, options);
        if (!result || !result.trim()) {
            return fallbackText;
        }
        return result;
    }
    catch (err) {
        console.error('[LLM Service] ❌ askLLM error:', err?.message || err);
        return fallbackText;
    }
}
/**
 * Tool-calling capable LLM invocation (Gemini / OpenAI / Groq via OpenAI-compatible tools API).
 * Falls back cleanly to standard askLLMSafe if provider is local or tool-calling is unsupported.
 */
async function askLLMWithTools(messages, tools, toolExecutor, fallbackText, options) {
    const active = getActiveLLMClient();
    if (!tools.length || active.provider === 'local') {
        const reply = await askLLMSafe(messages, fallbackText, options);
        return { reply, toolsExecuted: [] };
    }
    const maxTokens = Math.min(Math.max(options?.maxTokens || 512, 128), 1024);
    const temperature = options?.temperature !== undefined ? options.temperature : 0.25;
    const maxRounds = options?.maxRounds || 3;
    const toolsExecuted = [];
    activeLLMRequests++;
    try {
        const conversation = messages.map((m) => ({ role: m.role, content: m.content }));
        // Resolve client & model list (preferring Gemini key pool if present, else OpenAI/Groq)
        const pool = getGeminiKeyPool();
        let client = null;
        let modelName = active.model;
        let usedKeyEntry = null;
        if (pool.length > 0) {
            const now = Date.now();
            const sorted = [...pool].sort((a, b) => (a.cooldownUntil > now ? 1 : 0) - (b.cooldownUntil > now ? 1 : 0) || a.chatCount - b.chatCount);
            for (const entry of sorted) {
                if (entry.cooldownUntil > now)
                    continue;
                if ((0, redis_1.isRedisReady)()) {
                    try {
                        const ttl = await (0, redis_1.getRedisClient)()?.ttl(`llm:gemini:cooldown:${entry.index}`);
                        if (typeof ttl === 'number' && ttl > 0)
                            continue;
                    }
                    catch { }
                }
                usedKeyEntry = entry;
                client = entry.client;
                modelName = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
                break;
            }
        }
        else if (process.env.OPENAI_API_KEY?.startsWith('sk-') || process.env.GROQ_API_KEY?.trim()) {
            client = active.client;
        }
        if (!client) {
            const reply = await askLLMSafe(messages, fallbackText, options);
            return { reply, toolsExecuted };
        }
        for (let round = 0; round < maxRounds; round++) {
            const response = await client.chat.completions.create({
                model: modelName,
                messages: conversation,
                tools: tools,
                tool_choice: 'auto',
                max_tokens: maxTokens,
                temperature,
            });
            const choice = response.choices?.[0];
            const msg = choice?.message;
            if (!msg)
                break;
            const toolCalls = msg.tool_calls;
            if (Array.isArray(toolCalls) && toolCalls.length > 0) {
                conversation.push({
                    role: 'assistant',
                    content: msg.content || null,
                    tool_calls: toolCalls,
                });
                for (const tc of toolCalls) {
                    const fnName = tc?.function?.name || '';
                    let fnArgs = {};
                    try {
                        fnArgs = tc?.function?.arguments ? JSON.parse(tc.function.arguments) : {};
                    }
                    catch {
                        fnArgs = {};
                    }
                    let toolOutput = '{"error":"Tool execution failed"}';
                    try {
                        toolOutput = await toolExecutor(fnName, fnArgs);
                        toolsExecuted.push(fnName);
                    }
                    catch (toolErr) {
                        toolOutput = JSON.stringify({ error: toolErr?.message || 'Tool failed' });
                    }
                    conversation.push({
                        role: 'tool',
                        tool_call_id: tc.id,
                        content: toolOutput,
                    });
                }
                continue;
            }
            const cleaned = cleanThinkTags(msg.content || '');
            if (cleaned && cleaned.trim()) {
                if (usedKeyEntry)
                    usedKeyEntry.chatCount++;
                return { reply: cleaned, toolsExecuted };
            }
            break;
        }
    }
    catch (err) {
        console.warn('[LLM Tools] ⚠️ Tool-calling fallback to standard askLLMSafe:', err?.message || err);
    }
    finally {
        activeLLMRequests = Math.max(0, activeLLMRequests - 1);
    }
    const reply = await askLLMSafe(messages, fallbackText, options);
    return { reply, toolsExecuted };
}
//# sourceMappingURL=llmService.js.map