import { LocalServerConfig, VoiceProfile, VoiceSettings } from "../types";

const PROFILES_STORAGE_KEY = "voice_studio_profiles_v1";
const GEMINI_SEEDED_KEY = "voice_studio_gemini_seeded_v1";
const API_KEY_STORAGE_KEY = "voice_studio_elevenlabs_key_v1";
const LOCAL_SERVER_STORAGE_KEY = "voice_studio_local_server_v1";

export const DEFAULT_LOCAL_SERVER_CONFIG: LocalServerConfig = {
  url: "http://127.0.0.1:8765",
  model: "xtts_v2",
};

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  stability: 0.5,
  similarityBoost: 0.75,
  speed: 1.0,
};

export const BUILTIN_GEMINI_PROFILES: VoiceProfile[] = [
  {
    id: "builtin-gemini-kore",
    name: "Gemini - Kore (Nữ tự nhiên · Dùng ngay)",
    voiceId: "Kore",
    styleNote: "Giọng nữ rõ chữ, truyền cảm, dùng ngay không cần cài đặt thêm",
    createdAt: 1733000010000,
    engine: "gemini",
  },
  {
    id: "builtin-gemini-puck",
    name: "Gemini - Puck (Nam năng lượng · Dùng ngay)",
    voiceId: "Puck",
    styleNote: "Giọng nam trẻ trung, dứt khoát, hợp review và video ngắn",
    createdAt: 1733000011000,
    engine: "gemini",
  },
  {
    id: "builtin-gemini-charon",
    name: "Gemini - Charon (Nam trầm ấm · Dùng ngay)",
    voiceId: "Charon",
    styleNote: "Giọng nam trầm ổn, chậm rãi, hợp kể chuyện và podcast",
    createdAt: 1733000012000,
    engine: "gemini",
  },
];

export const DEFAULT_VOICE_PROFILES: VoiceProfile[] = [
  ...BUILTIN_GEMINI_PROFILES,
  {
    id: "preset-rachel",
    name: "ElevenLabs - Rachel (Đa ngôn ngữ)",
    voiceId: "21m00Tcm4TlvDq8ikWAM",
    styleNote: "Trầm ấm, rõ chữ, cần ElevenLabs API Key",
    createdAt: 1733000000000,
    engine: "elevenlabs",
  },
  {
    id: "preset-adam",
    name: "ElevenLabs - Adam (Tin tức)",
    voiceId: "pNInz6obpgDQGcFmaJgB",
    styleNote: "Nam tính, dứt khoát, cần ElevenLabs API Key",
    createdAt: 1733000001000,
    engine: "elevenlabs",
  },
];

export function loadVoiceProfiles(): VoiceProfile[] {
  try {
    const raw = window.localStorage.getItem(PROFILES_STORAGE_KEY);
    if (!raw) {
      window.localStorage.setItem(PROFILES_STORAGE_KEY, JSON.stringify(DEFAULT_VOICE_PROFILES));
      window.localStorage.setItem(GEMINI_SEEDED_KEY, "1");
      return DEFAULT_VOICE_PROFILES;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return DEFAULT_VOICE_PROFILES;
    }
    let normalized: VoiceProfile[] = parsed
      .filter(
        (item): item is VoiceProfile =>
          Boolean(item) &&
          typeof item.id === "string" &&
          typeof item.name === "string" &&
          typeof item.voiceId === "string"
      )
      .map((item) => ({
        ...item,
        engine:
          item.engine === "local"
            ? "local"
            : item.engine === "gemini"
              ? "gemini"
              : "elevenlabs",
      }));

    // One-time seed built-in Gemini TTS profiles for returning users so TTS works out-of-the-box
    const alreadySeeded = window.localStorage.getItem(GEMINI_SEEDED_KEY) === "1";
    const hasGemini = normalized.some((p) => p.engine === "gemini");
    if (!alreadySeeded && !hasGemini) {
      normalized = [...BUILTIN_GEMINI_PROFILES, ...normalized];
      window.localStorage.setItem(PROFILES_STORAGE_KEY, JSON.stringify(normalized));
      window.localStorage.setItem(GEMINI_SEEDED_KEY, "1");
    }

    return normalized;
  } catch {
    return DEFAULT_VOICE_PROFILES;
  }
}

export function saveVoiceProfiles(profiles: VoiceProfile[]): void {
  try {
    window.localStorage.setItem(PROFILES_STORAGE_KEY, JSON.stringify(profiles));
  } catch {
    // Ignore storage quota errors cleanly
  }
}

export function loadElevenLabsApiKey(): string {
  try {
    return window.localStorage.getItem(API_KEY_STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

export function saveElevenLabsApiKey(apiKey: string): void {
  try {
    const trimmed = apiKey.trim();
    if (!trimmed) {
      window.localStorage.removeItem(API_KEY_STORAGE_KEY);
    } else {
      window.localStorage.setItem(API_KEY_STORAGE_KEY, trimmed);
    }
  } catch {
    // Ignore storage quota errors cleanly
  }
}

export function normalizeLocalServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "";
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

export function loadLocalServerConfig(): LocalServerConfig {
  try {
    const raw = window.localStorage.getItem(LOCAL_SERVER_STORAGE_KEY);
    if (!raw) return DEFAULT_LOCAL_SERVER_CONFIG;
    const parsed = JSON.parse(raw);
    const url =
      typeof parsed?.url === "string" && normalizeLocalServerUrl(parsed.url)
        ? normalizeLocalServerUrl(parsed.url)
        : DEFAULT_LOCAL_SERVER_CONFIG.url;
    const model = parsed?.model === "f5_tts" ? "f5_tts" : "xtts_v2";
    return { url, model };
  } catch {
    return DEFAULT_LOCAL_SERVER_CONFIG;
  }
}

export function saveLocalServerConfig(config: LocalServerConfig): void {
  try {
    window.localStorage.setItem(LOCAL_SERVER_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota errors cleanly
  }
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function estimateReadingSeconds(text: string, speed: number): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const words = countWords(trimmed);
  const chars = trimmed.length;
  const baseByWords = words / 2.45;
  const baseByChars = chars / 13.5;
  const baseSeconds = (baseByWords + baseByChars) / 2;
  const safeSpeed = Math.min(1.2, Math.max(0.7, speed || 1.0));
  return Math.max(1, Math.round(baseSeconds / safeSpeed));
}

export function formatDuration(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return "0:00";
  const rounded = Math.floor(totalSeconds);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function formatTimestamp(ts: number): string {
  try {
    return new Intl.DateTimeFormat("vi-VN", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).format(new Date(ts));
  } catch {
    return "";
  }
}

export function buildDownloadFilename(
  voiceName: string,
  createdAt: number,
  format: "mp3" | "wav" | "srt" = "mp3"
): string {
  const slug = voiceName
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, 32);
  const d = new Date(createdAt);
  const stamp = `${d.getHours().toString().padStart(2, "0")}${d
    .getMinutes()
    .toString()
    .padStart(2, "0")}${d.getSeconds().toString().padStart(2, "0")}`;
  return `voice-studio-${slug || "audio"}-${stamp}.${format}`;
}
