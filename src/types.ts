export type TabId = "tts" | "profiles" | "settings";

export type TtsEngine = "gemini" | "elevenlabs" | "local";
export type LocalModelId = "xtts_v2" | "f5_tts";

export interface VoiceProfile {
  id: string;
  name: string;
  voiceId: string;
  styleNote: string;
  createdAt: number;
  engine?: TtsEngine;
  localSampleKey?: string;
  localSampleName?: string;
  refText?: string;
}

export interface VoiceSettings {
  stability: number;
  similarityBoost: number;
  speed: number;
}

export interface SubtitleCue {
  index: number;
  startSec: number;
  endSec: number;
  text: string;
}

export interface RecordingItem {
  id: string;
  audioUrl: string;
  text: string;
  voiceName: string;
  voiceId: string;
  createdAt: number;
  settings: VoiceSettings;
  charCount: number;
  format?: "mp3" | "wav";
  engine?: TtsEngine;
  chunkCount?: number;
  subtitles?: SubtitleCue[];
}

export interface ElevenLabsConnection {
  status: "idle" | "checking" | "connected" | "error";
  tier?: string;
  accountStatus?: string;
  characterCount?: number;
  characterLimit?: number;
  remainingCharacters?: number;
  nextResetUnix?: number | null;
  errorCode?: string;
  errorMessage?: string;
  lastCheckedAt?: number;
}

export interface LocalServerConfig {
  url: string;
  model: LocalModelId;
}

export interface LocalServerConnection {
  status: "idle" | "checking" | "connected" | "error";
  device?: string;
  activeModels?: string[];
  version?: string;
  errorMessage?: string;
  lastCheckedAt?: number;
}
