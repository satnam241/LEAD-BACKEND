import axios from 'axios';
import OpenAI, { toFile } from 'openai';
import { getGeminiKeyPool } from './llmService';
import { getRedisClient, isRedisReady } from '../config/redis';

const MAX_AUDIO_BYTES = 15 * 1024 * 1024; // 15 MB safety guard

function normalizeAudioMime(rawMime?: string | null): { mimeType: string; ext: string } {
  const base = (rawMime || 'audio/ogg').split(';')[0].trim().toLowerCase();
  if (base.includes('ogg') || base.includes('opus')) return { mimeType: 'audio/ogg', ext: 'ogg' };
  if (base.includes('mp4') || base.includes('m4a') || base.includes('aac')) return { mimeType: 'audio/mp4', ext: 'm4a' };
  if (base.includes('mpeg') || base.includes('mp3')) return { mimeType: 'audio/mpeg', ext: 'mp3' };
  if (base.includes('wav')) return { mimeType: 'audio/wav', ext: 'wav' };
  if (base.includes('webm')) return { mimeType: 'audio/webm', ext: 'webm' };
  return { mimeType: 'audio/ogg', ext: 'ogg' };
}

/**
 * Transcribes a WhatsApp voice note / audio buffer using:
 * 1. Gemini Key Pool (multimodal inline_data REST API)
 * 2. Groq Whisper fallback (whisper-large-v3-turbo)
 * 3. OpenAI Whisper fallback (whisper-1)
 */
export async function transcribeAudioBuffer(
  audioBuffer: Buffer,
  rawMimeType?: string | null
): Promise<string | null> {
  if (!audioBuffer || audioBuffer.length === 0) return null;
  if (audioBuffer.length > MAX_AUDIO_BYTES) {
    console.warn(`[AudioTranscribe] Audio too large (${audioBuffer.length} bytes), skipping.`);
    return null;
  }

  const { mimeType, ext } = normalizeAudioMime(rawMimeType);
  const base64Audio = audioBuffer.toString('base64');

  // 1. Gemini Key Pool via REST generateContent inline_data
  const pool = getGeminiKeyPool();
  if (pool.length > 0) {
    const candidateModels = Array.from(
      new Set(
        [
          process.env.GEMINI_AUDIO_MODEL,
          process.env.GEMINI_MODEL,
          'gemini-2.5-flash',
          'gemini-flash-latest',
        ].filter(Boolean)
      )
    ) as string[];

    const now = Date.now();
    const sortedPool = [...pool].sort((a, b) => {
      const aCd = a.cooldownUntil > now ? 1 : 0;
      const bCd = b.cooldownUntil > now ? 1 : 0;
      return aCd - bCd || a.chatCount - b.chatCount;
    });

    for (const keyEntry of sortedPool) {
      if (isRedisReady()) {
        try {
          const ttl = await getRedisClient()?.ttl(`llm:gemini:cooldown:${keyEntry.index}`);
          if (typeof ttl === 'number' && ttl > 0) continue;
        } catch {}
      }

      for (const modelName of candidateModels) {
        try {
          const res = await axios.post(
            `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${keyEntry.apiKey}`,
            {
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
            },
            { timeout: 30000 }
          );

          const text = (res.data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
          if (text && text.toUpperCase() !== 'UNCLEAR') {
            keyEntry.chatCount++;
            return text.replace(/^["']|["']$/g, '').trim();
          }
          if (text.toUpperCase() === 'UNCLEAR') {
            return null;
          }
        } catch (err: any) {
          const status = err?.response?.status || 0;
          if (status === 429) {
            keyEntry.rateLimitCount++;
            keyEntry.cooldownUntil = Date.now() + 60000;
            if (isRedisReady()) {
              getRedisClient()?.set(`llm:gemini:cooldown:${keyEntry.index}`, '1', 'EX', 60).catch(() => {});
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
      const groqClient = new OpenAI({
        baseURL: 'https://api.groq.com/openai/v1',
        apiKey: process.env.GROQ_API_KEY.trim(),
        timeout: 30000,
      });
      const file = await toFile(audioBuffer, `voice.${ext}`, { type: mimeType });
      const transcript = await groqClient.audio.transcriptions.create({
        file,
        model: process.env.GROQ_WHISPER_MODEL || 'whisper-large-v3-turbo',
      });
      const txt = (transcript?.text || '').trim();
      if (txt) return txt;
    } catch (err: any) {
      console.warn('[AudioTranscribe] Groq Whisper warning:', err?.message || err);
    }
  }

  // 3. OpenAI Whisper fallback
  if (process.env.OPENAI_API_KEY?.startsWith('sk-')) {
    try {
      const oaiClient = new OpenAI({
        baseURL: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
        apiKey: process.env.OPENAI_API_KEY.trim(),
        timeout: 30000,
      });
      const file = await toFile(audioBuffer, `voice.${ext}`, { type: mimeType });
      const transcript = await oaiClient.audio.transcriptions.create({
        file,
        model: 'whisper-1',
      });
      const txt = (transcript?.text || '').trim();
      if (txt) return txt;
    } catch (err: any) {
      console.warn('[AudioTranscribe] OpenAI Whisper warning:', err?.message || err);
    }
  }

  return null;
}
