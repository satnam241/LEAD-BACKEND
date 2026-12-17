"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.transcribeAudioBuffer = transcribeAudioBuffer;
const axios_1 = __importDefault(require("axios"));
const openai_1 = __importStar(require("openai"));
const llmService_1 = require("./llmService");
const redis_1 = require("../config/redis");
const MAX_AUDIO_BYTES = 15 * 1024 * 1024; // 15 MB safety guard
function normalizeAudioMime(rawMime) {
    const base = (rawMime || 'audio/ogg').split(';')[0].trim().toLowerCase();
    if (base.includes('ogg') || base.includes('opus'))
        return { mimeType: 'audio/ogg', ext: 'ogg' };
    if (base.includes('mp4') || base.includes('m4a') || base.includes('aac'))
        return { mimeType: 'audio/mp4', ext: 'm4a' };
    if (base.includes('mpeg') || base.includes('mp3'))
        return { mimeType: 'audio/mpeg', ext: 'mp3' };
    if (base.includes('wav'))
        return { mimeType: 'audio/wav', ext: 'wav' };
    if (base.includes('webm'))
        return { mimeType: 'audio/webm', ext: 'webm' };
    return { mimeType: 'audio/ogg', ext: 'ogg' };
}
/**
 * Transcribes a WhatsApp voice note / audio buffer using:
 * 1. Gemini Key Pool (multimodal inline_data REST API)
 * 2. Groq Whisper fallback (whisper-large-v3-turbo)
 * 3. OpenAI Whisper fallback (whisper-1)
 */
async function transcribeAudioBuffer(audioBuffer, rawMimeType) {
    if (!audioBuffer || audioBuffer.length === 0)
        return null;
    if (audioBuffer.length > MAX_AUDIO_BYTES) {
        console.warn(`[AudioTranscribe] Audio too large (${audioBuffer.length} bytes), skipping.`);
        return null;
    }
    const { mimeType, ext } = normalizeAudioMime(rawMimeType);
    const base64Audio = audioBuffer.toString('base64');
    // 1. Gemini Key Pool via REST generateContent inline_data
    const pool = (0, llmService_1.getGeminiKeyPool)();
    if (pool.length > 0) {
        const candidateModels = Array.from(new Set([
            process.env.GEMINI_AUDIO_MODEL,
            process.env.GEMINI_MODEL,
            'gemini-2.5-flash',
            'gemini-flash-latest',
        ].filter(Boolean)));
        const now = Date.now();
        const sortedPool = [...pool].sort((a, b) => {
            const aCd = a.cooldownUntil > now ? 1 : 0;
            const bCd = b.cooldownUntil > now ? 1 : 0;
            return aCd - bCd || a.chatCount - b.chatCount;
        });
        for (const keyEntry of sortedPool) {
            if ((0, redis_1.isRedisReady)()) {
                try {
                    const ttl = await (0, redis_1.getRedisClient)()?.ttl(`llm:gemini:cooldown:${keyEntry.index}`);
                    if (typeof ttl === 'number' && ttl > 0)
                        continue;
                }
                catch { }
            }
            for (const modelName of candidateModels) {
                try {
                    const res = await axios_1.default.post(`https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${keyEntry.apiKey}`, {
                        contents: [
                            {
                                role: 'user',
                                parts: [
                                    {
                                        text: 'Transcribe this WhatsApp voice message verbatim in its spoken language. If spoken in Hindi/Urdu mixed with English, write it cleanly in Hinglish (Roman script) or Devanagari Hindi. Return ONLY the transcribed text with zero quotes or explanation. If the audio is silent or unintelligible, return UNCLEAR.',
                                    },
                                    {
                                        inline_data: {
                                            mime_type: mimeType,
                                            data: base64Audio,
                                        },
                                    },
                                ],
                            },
                        ],
                        generationConfig: {
                            temperature: 0.1,
                            maxOutputTokens: 300,
                        },
                    }, { timeout: 30000 });
                    const text = (res.data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
                    if (text && text.toUpperCase() !== 'UNCLEAR') {
                        keyEntry.chatCount++;
                        return text.replace(/^["']|["']$/g, '').trim();
                    }
                    if (text.toUpperCase() === 'UNCLEAR') {
                        return null;
                    }
                }
                catch (err) {
                    const status = err?.response?.status || 0;
                    if (status === 429) {
                        keyEntry.rateLimitCount++;
                        keyEntry.cooldownUntil = Date.now() + 60000;
                        if ((0, redis_1.isRedisReady)()) {
                            (0, redis_1.getRedisClient)()?.set(`llm:gemini:cooldown:${keyEntry.index}`, '1', 'EX', 60).catch(() => { });
                        }
                        break;
                    }
                    console.warn(`[AudioTranscribe] Gemini ${modelName} warning:`, err?.response?.data?.error?.message || err?.message);
                }
            }
        }
    }
    // 2. Groq Whisper fallback
    if (process.env.GROQ_API_KEY?.trim()) {
        try {
            const groqClient = new openai_1.default({
                baseURL: 'https://api.groq.com/openai/v1',
                apiKey: process.env.GROQ_API_KEY.trim(),
                timeout: 30000,
            });
            const file = await (0, openai_1.toFile)(audioBuffer, `voice.${ext}`, { type: mimeType });
            const transcript = await groqClient.audio.transcriptions.create({
                file,
                model: process.env.GROQ_WHISPER_MODEL || 'whisper-large-v3-turbo',
            });
            const txt = (transcript?.text || '').trim();
            if (txt)
                return txt;
        }
        catch (err) {
            console.warn('[AudioTranscribe] Groq Whisper warning:', err?.message || err);
        }
    }
    // 3. OpenAI Whisper fallback
    if (process.env.OPENAI_API_KEY?.startsWith('sk-')) {
        try {
            const oaiClient = new openai_1.default({
                baseURL: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
                apiKey: process.env.OPENAI_API_KEY.trim(),
                timeout: 30000,
            });
            const file = await (0, openai_1.toFile)(audioBuffer, `voice.${ext}`, { type: mimeType });
            const transcript = await oaiClient.audio.transcriptions.create({
                file,
                model: 'whisper-1',
            });
            const txt = (transcript?.text || '').trim();
            if (txt)
                return txt;
        }
        catch (err) {
            console.warn('[AudioTranscribe] OpenAI Whisper warning:', err?.message || err);
        }
    }
    return null;
}
//# sourceMappingURL=audioTranscriptionService.js.map