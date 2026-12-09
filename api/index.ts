import "dotenv/config";
import express from "express";
import multer from "multer";
import path from "node:path";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";

function getGeminiApiKey(): string {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    throw new Error("MISSING_GEMINI_KEY");
  }
  return apiKey;
}

function getGeminiTextClient(): GoogleGenAI {
  return new GoogleGenAI({
    apiKey: getGeminiApiKey(),
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

function getGeminiTtsClient(): GoogleGenAI {
  return new GoogleGenAI({
    apiKey: getGeminiApiKey(),
    apiVersion: "v1beta",
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error(`TIMEOUT:${label}`) as Error & { status?: number };
          err.status = 504;
          reject(err);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const VALID_GEMINI_VOICES = new Set(["Kore", "Puck", "Charon", "Fenrir", "Zephyr"]);

function mapElevenLabsError(status: number, rawBody: string): { code: string; message: string } {
  let detailStatus = "";
  let detailMessage = "";

  try {
    const parsed = JSON.parse(rawBody);
    if (typeof parsed?.detail === "string") {
      detailMessage = parsed.detail;
    } else if (parsed?.detail && typeof parsed.detail === "object") {
      detailStatus = String(parsed.detail.status || "");
      detailMessage = String(parsed.detail.message || "");
    }
  } catch {
    detailMessage = rawBody.slice(0, 200);
  }

  const lowerStatus = detailStatus.toLowerCase();
  const lowerMsg = detailMessage.toLowerCase();

  if (
    status === 401 ||
    lowerStatus.includes("invalid_api_key") ||
    lowerStatus.includes("unauthorized") ||
    lowerMsg.includes("invalid api key")
  ) {
    return {
      code: "INVALID_API_KEY",
      message: "ElevenLabs API Key không hợp lệ hoặc đã hết hạn. Vui lòng kiểm tra lại trong tab Cài Đặt API.",
    };
  }

  if (
    lowerStatus.includes("quota_exceeded") ||
    lowerStatus.includes("insufficient_credits") ||
    lowerMsg.includes("quota") ||
    lowerMsg.includes("credits") ||
    status === 402
  ) {
    return {
      code: "QUOTA_EXCEEDED",
      message: "Tài khoản ElevenLabs đã hết hạn mức ký tự (quota). Vui lòng rút ngắn văn bản hoặc nâng cấp gói cước ElevenLabs.",
    };
  }

  if (
    status === 404 ||
    lowerStatus.includes("voice_not_found") ||
    (lowerMsg.includes("voice") && (lowerMsg.includes("not found") || lowerMsg.includes("does not exist")))
  ) {
    return {
      code: "INVALID_VOICE_ID",
      message: "Không tìm thấy Voice ID này trên tài khoản ElevenLabs của bạn. Hãy kiểm tra lại Voice ID trong tab Quản Lý Hồ Sơ Giọng.",
    };
  }

  if (
    lowerStatus.includes("can_not_use_instant_voice_cloning") ||
    lowerMsg.includes("instant voice cloning") ||
    (lowerMsg.includes("subscription") && lowerMsg.includes("clon"))
  ) {
    return {
      code: "CLONE_PLAN_REQUIRED",
      message: "Tài khoản ElevenLabs hiện tại chưa mở khóa tính năng Nhân bản giọng (Instant Voice Cloning). Cần gói Starter trở lên trên ElevenLabs.",
    };
  }

  if (
    lowerStatus.includes("voice_limit_reached") ||
    lowerMsg.includes("maximum amount of custom voices") ||
    lowerMsg.includes("voice limit")
  ) {
    return {
      code: "VOICE_LIMIT_REACHED",
      message: "Tài khoản ElevenLabs đã đạt giới hạn số lượng giọng tùy chỉnh. Hãy xóa bớt giọng cũ trên ElevenLabs hoặc nâng cấp gói.",
    };
  }

  if (status === 403) {
    return {
      code: "FORBIDDEN",
      message: "API Key hiện tại không có quyền truy cập tính năng này hoặc Voice ID thuộc quyền riêng tư khác.",
    };
  }

  if (status === 429) {
    return {
      code: "RATE_LIMIT",
      message: "Gửi quá nhiều yêu cầu cùng lúc tới ElevenLabs. Vui lòng đợi vài giây rồi thử lại.",
    };
  }

  if (status === 400 || status === 422) {
    return {
      code: "BAD_REQUEST",
      message: detailMessage
        ? `Yêu cầu không hợp lệ từ ElevenLabs: ${detailMessage}`
        : "Tham số giọng nói hoặc tệp âm thanh không hợp lệ. Vui lòng kiểm tra lại cấu hình.",
    };
  }

  return {
    code: "ELEVENLABS_ERROR",
    message: detailMessage
      ? `Lỗi từ ElevenLabs (${status}): ${detailMessage}`
      : `Không thể kết nối máy chủ ElevenLabs (Mã lỗi ${status}). Vui lòng thử lại sau.`,
  };
}

const ALLOWED_AUDIO_MIMES = new Set([
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/x-wav",
  "audio/wave",
  "audio/webm",
  "audio/ogg",
  "audio/mp4",
  "audio/m4a",
  "audio/x-m4a",
  "audio/aac",
  "audio/flac",
  "video/webm",
]);

const ALLOWED_AUDIO_EXTS = new Set([".mp3", ".wav", ".webm", ".ogg", ".m4a", ".mp4", ".aac", ".flac"]);

const cloneUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10 MB per sample
    files: 5,
  },
  fileFilter: (_req, file, cb) => {
    const baseMime = (file.mimetype || "").split(";")[0].trim().toLowerCase();
    const ext = path.extname(file.originalname || "").toLowerCase();
    if (ALLOWED_AUDIO_MIMES.has(baseMime) || ALLOWED_AUDIO_EXTS.has(ext)) {
      cb(null, true);
    } else {
      cb(new Error("INVALID_AUDIO_FORMAT"));
    }
  },
});

function sanitizeAudioFilename(originalName: string, mimeType: string, index: number): string {
  const ext = path.extname(originalName || "").toLowerCase();
  const safeExt = ALLOWED_AUDIO_EXTS.has(ext)
    ? ext
    : mimeType.includes("wav")
      ? ".wav"
      : mimeType.includes("mpeg") || mimeType.includes("mp3")
        ? ".mp3"
        : mimeType.includes("ogg")
          ? ".ogg"
          : mimeType.includes("mp4") || mimeType.includes("m4a")
            ? ".m4a"
            : ".webm";
  return `voice-sample-${index + 1}${safeExt}`;
}

async function callWithRetry<T>(fn: () => Promise<T>, maxAttempts = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err: unknown) {
      lastError = err;
      const status = (err as { status?: number })?.status;
      const msg = String((err as { message?: string })?.message || "");
      const isTransient =
        status === 503 ||
        status === 500 ||
        status === 502 ||
        status === 504 ||
        msg.includes("UNAVAILABLE") ||
        msg.includes("high demand") ||
        msg.includes("overloaded") ||
        msg.includes("TIMEOUT:");
      if (!isTransient || attempt >= maxAttempts) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 600 * attempt));
    }
  }
  throw lastError;
}

export function createApiApp(): express.Express {
  const app = express();
  app.use(express.json({ limit: "2mb" }));

  // 0. Server health & Gemini readiness probe for diagnostics
  app.get("/api/health", (_req, res) => {
    const apiKey = process.env.GEMINI_API_KEY;
    const geminiConfigured = Boolean(apiKey && apiKey !== "MY_GEMINI_API_KEY");
    return res.json({
      ok: true,
      server: process.env.VERCEL ? "vercel" : "express",
      geminiConfigured,
    });
  });

  // 1. Optimize Vietnamese spoken text via Gemini API (server-side)
  app.post("/api/optimize-speech", async (req, res) => {
    try {
      const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
      const styleNote = typeof req.body?.styleNote === "string" ? req.body.styleNote.trim() : "";

      if (!text) {
        return res.status(400).json({
          error: "Vui lòng nhập văn bản trước khi tối ưu bằng Gemini.",
        });
      }

      if (text.length > 15000) {
        return res.status(400).json({
          error: "Đoạn gửi lên quá dài (tối đa 15.000 ký tự cho mỗi yêu cầu).",
        });
      }

      const ai = getGeminiTextClient();

      const systemInstruction = [
        "Bạn là biên tập viên kịch bản thu âm chuyên nghiệp cho tiếng Việt và các hệ thống TTS (viXTTS, Gemini TTS, ElevenLabs).",
        "Nhiệm vụ: Chuyển văn bản thành văn nói tiếng Việt tự nhiên, mượt mà, dễ đọc thành tiếng mà KHÔNG làm mất ý gốc.",
        "Quy tắc bắt buộc:",
        "1. Chia các câu dài trên 25 từ thành các câu ngắn gọn, vừa hơi thở, luôn kết thúc bằng dấu chấm (.), dấu hỏi (?) hoặc dấu chấm than (!).",
        "2. Chuyển TOÀN BỘ ký hiệu kỹ thuật, tỉ lệ, đơn vị, tên file và từ viết tắt khó đọc thành chữ tiếng Việt tự nhiên (ví dụ: '1280×720' -> 'một nghìn hai trăm tám mươi nhân bảy trăm hai mươi', '24fps' -> 'hai mươi bốn khung hình trên giây', '60,7 MB' -> 'sáu mươi phẩy bảy mê-ga-bai', '80/20' -> 'tám mươi hai mươi', '16:9' -> 'mười sáu chín', '.srt' -> 'chấm ét rờ tê', '2D' -> 'hai đê', '—' -> dấu phẩy hoặc dấu chấm).",
        "3. Giữ nguyên ý nghĩa, mạch kể và chia đoạn xuống dòng rõ ràng để người làm video dễ theo dõi.",
        "4. KHÔNG thêm tiêu đề, KHÔNG giải thích, KHÔNG dùng ký tự markdown (*, #, - đầu dòng). Chỉ trả về duy nhất văn bản tiếng Việt đã tối ưu.",
        styleNote ? `5. Điều chỉnh nhẹ nhịp điệu câu chữ cho phù hợp với phong cách: "${styleNote}".` : "",
      ]
        .filter(Boolean)
        .join("\n");

      let response;
      try {
        // Fast primary model (gemini-3.1-flash-lite) for 1-4s latency on both AI Studio and Vercel Serverless
        response = await withTimeout(
          ai.models.generateContent({
            model: "gemini-3.1-flash-lite",
            contents: text,
            config: {
              systemInstruction,
              thinkingConfig: {
                thinkingLevel: ThinkingLevel.MINIMAL,
              },
            },
          }),
          15_000,
          "gemini-3.1-flash-lite"
        );
      } catch (primaryErr: unknown) {
        const pStatus = (primaryErr as { status?: number })?.status;
        const pMsg = String((primaryErr as { message?: string })?.message || "");
        const isAuthError =
          pStatus === 401 ||
          pStatus === 403 ||
          pMsg.includes("API_KEY_INVALID") ||
          pMsg.includes("PERMISSION_DENIED");
        if (isAuthError) {
          throw primaryErr;
        }
        // Fallback to gemini-4-hydrogen with a strict 18s timeout
        response = await withTimeout(
          ai.models.generateContent({
            model: "gemini-4-hydrogen",
            contents: text,
            config: {
              systemInstruction,
              thinkingConfig: {
                thinkingLevel: ThinkingLevel.LOW,
              },
            },
          }),
          18_000,
          "gemini-4-hydrogen"
        );
      }

      const optimizedText = (response.text || "").trim();
      if (!optimizedText) {
        return res.status(502).json({
          code: "EMPTY_GEMINI_RESPONSE",
          error: "Gemini không trả về nội dung tối ưu. Vui lòng thử lại.",
        });
      }

      return res.json({ optimizedText });
    } catch (err: unknown) {
      const errorObj = err as { message?: string; status?: number };
      const msg = errorObj?.message || "";
      console.error("[/api/optimize-speech] Error:", msg);

      if (msg === "MISSING_GEMINI_KEY") {
        return res.status(503).json({
          code: "MISSING_GEMINI_KEY",
          error: process.env.VERCEL
            ? "Chưa gắn biến GEMINI_API_KEY trong Vercel (Project → Settings → Environment Variables → thêm GEMINI_API_KEY rồi Redeploy)."
            : "Chưa cấu hình GEMINI_API_KEY trong môi trường máy chủ (Settings > Secrets).",
        });
      }

      if (msg.includes("API_KEY_INVALID") || msg.includes("PERMISSION_DENIED") || errorObj?.status === 403) {
        return res.status(403).json({
          code: "API_KEY_INVALID",
          error: "Khóa Gemini API không hợp lệ hoặc bị từ chối quyền truy cập. Vui lòng kiểm tra lại GEMINI_API_KEY.",
        });
      }

      if (msg.includes("RESOURCE_EXHAUSTED") || errorObj?.status === 429) {
        return res.status(429).json({
          code: "RATE_LIMIT",
          error: "Đã vượt quá giới hạn lượt gọi Gemini API. Vui lòng đợi một lát rồi thử lại.",
        });
      }

      if (
        errorObj?.status === 503 ||
        errorObj?.status === 504 ||
        msg.includes("UNAVAILABLE") ||
        msg.includes("overloaded") ||
        msg.includes("TIMEOUT:")
      ) {
        return res.status(503).json({
          code: "UPSTREAM_UNAVAILABLE",
          error: "Máy chủ Gemini phản hồi chậm hoặc tạm quá tải. Vui lòng bấm Thử lại sau vài giây.",
          statusCode: 503,
        });
      }

      return res
        .status(errorObj?.status && errorObj.status >= 400 && errorObj.status < 600 ? errorObj.status : 500)
        .json({
          code: "GEMINI_ERROR",
          error: "Không thể tối ưu văn bản lúc này. Vui lòng kiểm tra kết nối và thử lại.",
          statusCode: errorObj?.status || 500,
        });
    }
  });

  // 1b. Built-in Gemini Text-to-Speech (zero external setup required)
  app.post("/api/gemini/tts", async (req, res) => {
    try {
      const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
      const voiceNameRaw = typeof req.body?.voiceName === "string" ? req.body.voiceName.trim() : "Kore";
      const styleNote = typeof req.body?.styleNote === "string" ? req.body.styleNote.trim() : "";
      const speed = Number(req.body?.speed ?? 1.0);

      if (!text) {
        return res.status(400).json({
          error: "Vui lòng nhập văn bản cần chuyển đổi thành giọng nói.",
        });
      }

      if (text.length > 5000) {
        return res.status(400).json({
          error: "Văn bản quá dài cho mỗi lần đọc bằng Gemini TTS (tối đa 5.000 ký tự).",
        });
      }

      const voiceName = VALID_GEMINI_VOICES.has(voiceNameRaw) ? voiceNameRaw : "Kore";
      const paceHint =
        speed <= 0.85
          ? "Nói chậm rãi, rõ ràng từng chữ."
          : speed >= 1.12
            ? "Nói nhanh vừa phải, năng lượng, dứt khoát."
            : "Nói với tốc độ tự nhiên, mạch lạc.";

      const combinedStyle = [
        "Giọng tiếng Việt tự nhiên, truyền cảm, phát âm chuẩn.",
        styleNote,
        paceHint,
      ]
        .filter(Boolean)
        .join(" ");

      const ttsAi = getGeminiTtsClient();
      const response = await callWithRetry(
        () =>
          withTimeout(
            ttsAi.models.generateContent({
              model: "gemini-3.8-flash-lite-tts",
              contents: [
                {
                  role: "user",
                  parts: [
                    {
                      text,
                      speechMetadata: {
                        style: combinedStyle,
                      },
                    },
                  ],
                },
              ],
              config: {
                responseModalities: ["AUDIO"],
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: { voiceName },
                  },
                },
              },
            }),
            35_000,
            "gemini-3.8-flash-lite-tts"
          ),
        2
      );

      const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (!base64Audio) {
        return res.status(502).json({
          code: "EMPTY_AUDIO",
          error: "Gemini TTS không trả về dữ liệu âm thanh. Vui lòng thử lại.",
        });
      }

      const wavBuffer = Buffer.from(base64Audio, "base64");
      res.setHeader("Content-Type", "audio/wav");
      res.setHeader("Content-Length", String(wavBuffer.length));
      res.setHeader("Cache-Control", "no-store");
      return res.send(wavBuffer);
    } catch (err: unknown) {
      const errorObj = err as { message?: string; status?: number };
      const msg = errorObj?.message || "";
      console.error("[/api/gemini/tts] Error:", msg);

      if (msg === "MISSING_GEMINI_KEY") {
        return res.status(503).json({
          code: "MISSING_GEMINI_KEY",
          error: process.env.VERCEL
            ? "Chưa gắn biến GEMINI_API_KEY trong Vercel (Project → Settings → Environment Variables → thêm GEMINI_API_KEY rồi Redeploy)."
            : "Chưa cấu hình GEMINI_API_KEY trong môi trường máy chủ (Settings > Secrets).",
        });
      }

      if (msg.includes("API_KEY_INVALID") || msg.includes("PERMISSION_DENIED") || errorObj?.status === 403) {
        return res.status(403).json({
          code: "API_KEY_INVALID",
          error: "Khóa Gemini API chưa có quyền truy cập hoặc không hợp lệ. Vui lòng kiểm tra lại GEMINI_API_KEY.",
        });
      }

      if (msg.includes("RESOURCE_EXHAUSTED") || errorObj?.status === 429) {
        return res.status(429).json({
          code: "RATE_LIMIT",
          error: "Đã vượt quá giới hạn lượt gọi Gemini TTS. Vui lòng đợi một lát rồi thử lại.",
        });
      }

      if (errorObj?.status === 503 || msg.includes("UNAVAILABLE") || msg.includes("overloaded")) {
        return res.status(503).json({
          code: "UPSTREAM_UNAVAILABLE",
          error: "Dịch vụ Gemini TTS đang tạm quá tải (503). Vui lòng thử lại sau vài giây.",
          statusCode: 503,
        });
      }

      return res
        .status(errorObj?.status && errorObj.status >= 400 && errorObj.status < 600 ? errorObj.status : 500)
        .json({
          code: "GEMINI_TTS_ERROR",
          error: "Không thể tạo âm thanh bằng Gemini TTS lúc này. Vui lòng thử lại.",
          statusCode: errorObj?.status || 500,
        });
    }
  });

  // 2. Verify ElevenLabs API Key & fetch subscription quota
  app.post("/api/elevenlabs/verify", async (req, res) => {
    try {
      const apiKey = typeof req.body?.apiKey === "string" ? req.body.apiKey.trim() : "";
      if (!apiKey) {
        return res.status(400).json({
          code: "MISSING_API_KEY",
          error: "Vui lòng nhập ElevenLabs API Key.",
        });
      }

      const response = await fetch("https://api.elevenlabs.io/v1/user/subscription", {
        method: "GET",
        headers: {
          "xi-api-key": apiKey,
          Accept: "application/json",
        },
      });

      const rawText = await response.text();
      if (!response.ok) {
        const mapped = mapElevenLabsError(response.status, rawText);
        return res.status(response.status).json({
          code: mapped.code,
          error: mapped.message,
        });
      }

      const data = JSON.parse(rawText);
      const characterCount = Number(data?.character_count ?? 0);
      const characterLimit = Number(data?.character_limit ?? 0);
      const remainingCharacters = Math.max(0, characterLimit - characterCount);

      return res.json({
        connected: true,
        tier: String(data?.tier || "free"),
        status: String(data?.status || "active"),
        characterCount,
        characterLimit,
        remainingCharacters,
        nextResetUnix:
          typeof data?.next_character_count_reset_unix === "number"
            ? data.next_character_count_reset_unix
            : null,
      });
    } catch (err: unknown) {
      console.error("[/api/elevenlabs/verify] Error:", err);
      return res.status(502).json({
        code: "NETWORK_ERROR",
        error: "Không thể kết nối tới máy chủ ElevenLabs. Vui lòng kiểm tra kết nối mạng.",
      });
    }
  });

  // 3. Fetch voices from user's ElevenLabs account (optional sync helper for Tab 2)
  app.post("/api/elevenlabs/voices", async (req, res) => {
    try {
      const apiKey = typeof req.body?.apiKey === "string" ? req.body.apiKey.trim() : "";
      if (!apiKey) {
        return res.status(400).json({
          code: "MISSING_API_KEY",
          error: "Vui lòng lưu ElevenLabs API Key trong tab Cài Đặt API trước khi đồng bộ giọng.",
        });
      }

      const response = await fetch("https://api.elevenlabs.io/v1/voices", {
        method: "GET",
        headers: {
          "xi-api-key": apiKey,
          Accept: "application/json",
        },
      });

      const rawText = await response.text();
      if (!response.ok) {
        const mapped = mapElevenLabsError(response.status, rawText);
        return res.status(response.status).json({
          code: mapped.code,
          error: mapped.message,
        });
      }

      const data = JSON.parse(rawText);
      const voices = Array.isArray(data?.voices)
        ? data.voices.map((v: Record<string, unknown>) => {
            const labels = v.labels && typeof v.labels === "object" ? (v.labels as Record<string, string>) : {};
            const styleBits = [labels.accent, labels.description, labels.use_case, v.category]
              .filter(Boolean)
              .map(String);
            return {
              voiceId: String(v.voice_id || ""),
              name: String(v.name || "Giọng không tên"),
              styleNote: styleBits.length > 0 ? styleBits.join(" · ") : "Giọng từ tài khoản ElevenLabs",
            };
          })
        : [];

      return res.json({ voices });
    } catch (err: unknown) {
      console.error("[/api/elevenlabs/voices] Error:", err);
      return res.status(502).json({
        code: "NETWORK_ERROR",
        error: "Không thể tải danh sách giọng từ ElevenLabs. Vui lòng thử lại.",
      });
    }
  });

  // 4. Generate Text-to-Speech Audio via ElevenLabs (eleven_multilingual_v2)
  app.post("/api/elevenlabs/tts", async (req, res) => {
    try {
      const apiKey = typeof req.body?.apiKey === "string" ? req.body.apiKey.trim() : "";
      const voiceId = typeof req.body?.voiceId === "string" ? req.body.voiceId.trim() : "";
      const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
      const stability = Number(req.body?.stability ?? 0.5);
      const similarityBoost = Number(req.body?.similarityBoost ?? 0.75);
      const speed = Number(req.body?.speed ?? 1.0);

      if (!apiKey) {
        return res.status(400).json({
          code: "MISSING_API_KEY",
          error: "Chưa có ElevenLabs API Key. Vui lòng nhập và lưu khóa trong tab Cài Đặt API.",
        });
      }

      if (!voiceId || !/^[a-zA-Z0-9_-]{4,64}$/.test(voiceId)) {
        return res.status(400).json({
          code: "INVALID_VOICE_ID",
          error: "Voice ID không hợp lệ. Hãy kiểm tra lại định dạng Voice ID trong tab Quản Lý Hồ Sơ Giọng.",
        });
      }

      if (!text) {
        return res.status(400).json({
          code: "EMPTY_TEXT",
          error: "Vui lòng nhập nội dung văn bản cần chuyển thành giọng nói.",
        });
      }

      const clampedStability = Math.min(1, Math.max(0, Number.isFinite(stability) ? stability : 0.5));
      const clampedSimilarity = Math.min(1, Math.max(0, Number.isFinite(similarityBoost) ? similarityBoost : 0.75));
      const clampedSpeed = Math.min(1.2, Math.max(0.7, Number.isFinite(speed) ? speed : 1.0));

      const elevenUrl = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`;
      const response = await fetch(elevenUrl, {
        method: "POST",
        headers: {
          "xi-api-key": apiKey,
          "Content-Type": "application/json",
          Accept: "audio/mpeg",
        },
        body: JSON.stringify({
          text,
          model_id: "eleven_multilingual_v2",
          voice_settings: {
            stability: clampedStability,
            similarity_boost: clampedSimilarity,
            speed: clampedSpeed,
          },
        }),
      });

      if (!response.ok) {
        const rawText = await response.text();
        const mapped = mapElevenLabsError(response.status, rawText);
        return res.status(response.status).json({
          code: mapped.code,
          error: mapped.message,
        });
      }

      const arrayBuffer = await response.arrayBuffer();
      const audioBuffer = Buffer.from(arrayBuffer);

      res.setHeader("Content-Type", "audio/mpeg");
      res.setHeader("Content-Length", String(audioBuffer.length));
      res.setHeader("Cache-Control", "no-store");
      return res.send(audioBuffer);
    } catch (err: unknown) {
      console.error("[/api/elevenlabs/tts] Error:", err);
      return res.status(502).json({
        code: "NETWORK_ERROR",
        error: "Không thể kết nối tới ElevenLabs để tạo âm thanh. Vui lòng thử lại.",
      });
    }
  });

  // 5. Instant Voice Cloning directly via ElevenLabs API
  app.post("/api/elevenlabs/clone", (req, res) => {
    cloneUpload.array("files", 5)(req, res, async (uploadErr: unknown) => {
      if (uploadErr) {
        const err = uploadErr as { code?: string; message?: string };
        if (err?.code === "LIMIT_FILE_SIZE") {
          return res.status(413).json({
            code: "FILE_TOO_LARGE",
            error: "Mỗi tệp mẫu giọng tối đa 10 MB. Vui lòng rút ngắn hoặc nén nhỏ tệp âm thanh.",
          });
        }
        if (err?.code === "LIMIT_FILE_COUNT" || err?.code === "LIMIT_UNEXPECTED_FILE") {
          return res.status(400).json({
            code: "TOO_MANY_FILES",
            error: "Tối đa 5 tệp mẫu âm thanh cho mỗi lần nhân bản giọng.",
          });
        }
        if (err?.message === "INVALID_AUDIO_FORMAT") {
          return res.status(400).json({
            code: "INVALID_AUDIO_FORMAT",
            error: "Định dạng tệp không được hỗ trợ. Vui lòng dùng tệp MP3, WAV, M4A, OGG, FLAC hoặc WebM.",
          });
        }
        return res.status(400).json({
          code: "UPLOAD_ERROR",
          error: "Không thể xử lý tệp âm thanh tải lên. Vui lòng thử lại.",
        });
      }

      try {
        const apiKey = typeof req.body?.apiKey === "string" ? req.body.apiKey.trim() : "";
        const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
        const description = typeof req.body?.description === "string" ? req.body.description.trim().slice(0, 300) : "";
        const removeBackgroundNoise =
          req.body?.removeBackgroundNoise === "true" || req.body?.removeBackgroundNoise === true;
        const uploadedFiles = Array.isArray(req.files) ? (req.files as Express.Multer.File[]) : [];

        if (!apiKey) {
          return res.status(400).json({
            code: "MISSING_API_KEY",
            error: "Chưa có ElevenLabs API Key. Vui lòng lưu khóa trong tab Cài Đặt API trước khi nhân bản giọng.",
          });
        }

        if (!name || name.length > 80) {
          return res.status(400).json({
            code: "INVALID_NAME",
            error: "Vui lòng đặt tên gợi nhớ cho giọng AI (tối đa 80 ký tự).",
          });
        }

        if (uploadedFiles.length === 0) {
          return res.status(400).json({
            code: "NO_AUDIO_SAMPLES",
            error: "Vui lòng thu âm trực tiếp hoặc tải lên ít nhất 1 tệp mẫu giọng nói.",
          });
        }

        const elevenForm = new FormData();
        elevenForm.append("name", name);
        if (description) {
          elevenForm.append("description", description);
        }
        elevenForm.append("remove_background_noise", removeBackgroundNoise ? "true" : "false");

        uploadedFiles.forEach((file, index) => {
          const baseMime = (file.mimetype || "audio/webm").split(";")[0].trim() || "audio/webm";
          const safeFilename = sanitizeAudioFilename(file.originalname, baseMime, index);
          const blob = new Blob([new Uint8Array(file.buffer)], { type: baseMime });
          elevenForm.append("files", blob, safeFilename);
        });

        const response = await fetch("https://api.elevenlabs.io/v1/voices/add", {
          method: "POST",
          headers: {
            "xi-api-key": apiKey,
            Accept: "application/json",
          },
          body: elevenForm,
        });

        const rawText = await response.text();
        if (!response.ok) {
          const mapped = mapElevenLabsError(response.status, rawText);
          return res.status(response.status).json({
            code: mapped.code,
            error: mapped.message,
          });
        }

        const data = JSON.parse(rawText);
        const voiceId = typeof data?.voice_id === "string" ? data.voice_id : "";
        if (!voiceId) {
          return res.status(502).json({
            code: "MISSING_VOICE_ID",
            error: "ElevenLabs đã phản hồi nhưng không trả về Voice ID. Vui lòng thử đồng bộ lại danh sách giọng.",
          });
        }

        return res.json({
          voiceId,
          name,
          styleNote: description || "Giọng AI nhân bản trực tiếp từ Voice Studio",
          requiresVerification: Boolean(data?.requires_verification),
        });
      } catch (err: unknown) {
        console.error("[/api/elevenlabs/clone] Error:", (err as Error)?.message || "unknown");
        return res.status(502).json({
          code: "NETWORK_ERROR",
          error: "Không thể kết nối tới ElevenLabs để nhân bản giọng nói. Vui lòng thử lại.",
        });
      }
    });
  });

  // Catch-all JSON 404 for unknown /api/* endpoints
  app.use("/api", (_req, res) => {
    return res.status(404).json({
      code: "API_NOT_FOUND",
      error: "Không tìm thấy đường dẫn API yêu cầu.",
    });
  });

  return app;
}

const app = createApiApp();
export default app;
