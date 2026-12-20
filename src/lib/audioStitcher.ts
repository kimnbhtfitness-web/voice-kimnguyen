import { SubtitleCue } from "../types";
import { buildDownloadFilename } from "./storage";

export interface ScriptChunk {
  index: number;
  text: string;
  isParagraphEnd: boolean;
}

export interface StitchedAudioResult {
  wavBlob: Blob;
  durationSec: number;
  subtitles: SubtitleCue[];
}

/**
 * Normalizes technical symbols, ratios, units, and punctuation into clean Vietnamese speech tokens
 * so offline models like viXTTS read smoothly without stalling or hallucinating tokens.
 */
export function normalizeVietnameseForOfflineTts(raw: string): string {
  let s = raw.replace(/\r\n/g, "\n").trim();
  if (!s) return "";

  // Replace em-dash / en-dash / bullet characters with natural pauses
  s = s.replace(/[—–]/g, ", ");
  s = s.replace(/^\s*[-*•●]\s+/gm, "");

  // Common video/tech extensions & abbreviations
  s = s.replace(/\.srt\b/gi, " chấm ét rờ tê");
  s = s.replace(/\.mp4\b/gi, " chấm mờ pê bốn");
  s = s.replace(/\.mp3\b/gi, " chấm mờ pê ba");
  s = s.replace(/\.wav\b/gi, " chấm wê a vê");
  s = s.replace(/\b(\d+(?:[.,]\d+)?)\s*fps\b/gi, "$1 khung hình trên giây");
  s = s.replace(/\b(\d+(?:[.,]\d+)?)\s*MB\b/g, "$1 mê ga bai");
  s = s.replace(/\b(\d+(?:[.,]\d+)?)\s*GB\b/g, "$1 gi ga bai");
  s = s.replace(/\b(\d+(?:[.,]\d+)?)\s*KB\b/g, "$1 ki lô bai");
  s = s.replace(/\b(\d+(?:[.,]\d+)?)\s*Hz\b/gi, "$1 héc");
  s = s.replace(/\b(\d+(?:[.,]\d+)?)\s*kHz\b/gi, "$1 ki lô héc");
  s = s.replace(/\b(\d+(?:[.,]\d+)?)\s*km\b/gi, "$1 ki lô mét");
  s = s.replace(/\b(\d+(?:[.,]\d+)?)\s*cm\b/gi, "$1 xen ti mét");
  s = s.replace(/\b(\d+(?:[.,]\d+)?)\s*kg\b/gi, "$1 ki lô gam");
  s = s.replace(/\b(\d+(?:[.,]\d+)?)\s*%/g, "$1 phần trăm");
  s = s.replace(/\b2D\b/g, "hai đê");
  s = s.replace(/\b3D\b/g, "ba đê");
  s = s.replace(/\b4K\b/g, "bốn ca");
  s = s.replace(/\bFull\s*HD\b/gi, "phun hát đê");
  s = s.replace(/\bHD\b/g, "hát đê");
  s = s.replace(/\bAI\b/g, "ây ai");
  s = s.replace(/\bTTS\b/g, "tê tê ét");
  s = s.replace(/\bZone\s*(\d+)/gi, "vùng $1");

  // Dimensions & multiplication: 1280×720 or 1280x720 or 4x4
  s = s.replace(/(\d+)\s*[×xX]\s*(\d+)/g, "$1 nhân $2");
  // Aspect ratios like 16:9, 9:16, 4:3
  s = s.replace(/\b(\d{1,2})\s*:\s*(\d{1,2})\b/g, "$1 chia $2");
  // Ratios / fractions like 80/20
  s = s.replace(/\b(\d{1,3})\s*\/\s*(\d{1,3})\b/g, "$1 trên $2");
  // Decimal comma between digits: 60,7 -> 60 phẩy 7
  s = s.replace(/(\d+),(\d+)/g, "$1 phẩy $2");
  // Plus sign between words/numbers
  s = s.replace(/\s*\+\s*/g, " cộng ");

  // Convert parentheses into light commas so pauses sound natural
  s = s.replace(/\s*\(\s*/g, ", ");
  s = s.replace(/\s*\)\s*/g, ", ");

  // Clean duplicate punctuation & extra spaces while keeping paragraph breaks
  s = s.replace(/[ \t]+/g, " ");
  s = s.replace(/\s*,\s*,+/g, ", ");
  s = s.replace(/,\s*([.!?…])/g, "$1");
  s = s.replace(/\n{3,}/g, "\n\n");

  return s
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .trim();
}

function splitLongSentence(sentence: string, maxChars: number): string[] {
  const clean = sentence.trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  // Try splitting on commas / semicolons / colons first
  const clauses = clean
    .split(/(?<=[,;:])\s+/)
    .map((c) => c.trim())
    .filter(Boolean);

  const out: string[] = [];
  let buf = "";

  for (const clause of clauses) {
    if (clause.length > maxChars) {
      if (buf) {
        out.push(buf.trim());
        buf = "";
      }
      // Hard word-boundary split for very long clauses
      const words = clause.split(/\s+/);
      let wBuf = "";
      for (const word of words) {
        if (wBuf && wBuf.length + word.length + 1 > maxChars) {
          out.push(wBuf.trim());
          wBuf = word;
        } else {
          wBuf = wBuf ? `${wBuf} ${word}` : word;
        }
      }
      if (wBuf) out.push(wBuf.trim());
      continue;
    }

    if (buf && buf.length + clause.length + 1 > maxChars) {
      out.push(buf.trim());
      buf = clause;
    } else {
      buf = buf ? `${buf} ${clause}` : clause;
    }
  }

  if (buf) out.push(buf.trim());
  return out;
}

/**
 * Splits a long Vietnamese video script (2-10+ minutes) into clean sentence-bounded chunks
 * sized appropriately for the active engine (CPU Local, GPU Local, Gemini TTS, or ElevenLabs).
 */
export function splitScriptIntoChunks(text: string, maxChars: number): ScriptChunk[] {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  const paragraphs = normalized
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const chunks: ScriptChunk[] = [];

  for (const paragraph of paragraphs) {
    const rawSentences = paragraph
      .split(/(?<=[.!?…])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const atomicParts: string[] = [];
    for (const s of rawSentences) {
      atomicParts.push(...splitLongSentence(s, maxChars));
    }

    const paragraphChunks: string[] = [];
    let current = "";

    for (const part of atomicParts) {
      if (current && current.length + part.length + 1 > maxChars) {
        paragraphChunks.push(current.trim());
        current = part;
      } else {
        current = current ? `${current} ${part}` : part;
      }
    }
    if (current) {
      paragraphChunks.push(current.trim());
    }

    paragraphChunks.forEach((chunkText, idx) => {
      const cleanedEnd = chunkText.replace(/[,;:\s]+$/, "").trim();
      const baseText = cleanedEnd || chunkText;
      const ensured = /[.!?…]$/.test(baseText) ? baseText : `${baseText}.`;
      chunks.push({
        index: chunks.length,
        text: ensured,
        isParagraphEnd: idx === paragraphChunks.length - 1,
      });
    });
  }

  return chunks;
}

/**
 * Splits very long scripts (5-10 min) into ~2,200-char sections for fast parallel/sequential Gemini optimization
 * so each request completes in a few seconds on Vercel Serverless without output truncation.
 */
export function splitTextForOptimization(text: string, maxSectionChars = 2200): string[] {
  const clean = text.replace(/\r\n/g, "\n").trim();
  if (!clean) return [];
  if (clean.length <= maxSectionChars) return [clean];

  const paragraphs = clean
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const sections: string[] = [];
  let buf = "";

  for (const p of paragraphs) {
    if (p.length > maxSectionChars) {
      if (buf) {
        sections.push(buf);
        buf = "";
      }
      const subChunks = splitScriptIntoChunks(p, maxSectionChars);
      for (const sc of subChunks) {
        sections.push(sc.text);
      }
      continue;
    }

    if (buf && buf.length + p.length + 2 > maxSectionChars) {
      sections.push(buf);
      buf = p;
    } else {
      buf = buf ? `${buf}\n\n${p}` : p;
    }
  }

  if (buf) sections.push(buf);
  return sections;
}

function resampleMono(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const output = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const srcPos = i * ratio;
    const idx = Math.floor(srcPos);
    const frac = srcPos - idx;
    const a = input[idx] ?? 0;
    const b = input[Math.min(idx + 1, input.length - 1)] ?? a;
    output[i] = a + (b - a) * frac;
  }
  return output;
}

function applyEdgeFades(samples: Float32Array, sampleRate: number, fadeMs = 6): Float32Array {
  const fadeSamples = Math.min(Math.floor((sampleRate * fadeMs) / 1000), Math.floor(samples.length / 4));
  if (fadeSamples <= 1) return samples;
  const out = new Float32Array(samples);
  for (let i = 0; i < fadeSamples; i++) {
    const gain = i / fadeSamples;
    out[i] *= gain;
    out[out.length - 1 - i] *= gain;
  }
  return out;
}

function encodeMonoPcm16Wav(samples: Float32Array, sampleRate: number): Blob {
  const numChannels = 1;
  const bitsPerSample = 16;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }

  return new Blob([buffer], { type: "audio/wav" });
}

/**
 * Decodes multiple audio blobs (WAV or MP3), stitches them seamlessly into a single 24kHz mono WAV
 * with natural pauses between sentences/paragraphs, and builds exact synchronized SRT cues.
 */
export async function stitchAudioBlobsToWav(
  segments: { blob: Blob; text: string; isParagraphEnd: boolean }[],
  options?: { sentencePauseSec?: number; paragraphPauseSec?: number; targetSampleRate?: number }
): Promise<StitchedAudioResult> {
  if (segments.length === 0) {
    throw new Error("EMPTY_SEGMENTS");
  }

  const targetRate = options?.targetSampleRate ?? 24000;
  const sentencePauseSec = options?.sentencePauseSec ?? 0.22;
  const paragraphPauseSec = options?.paragraphPauseSec ?? 0.48;

  const AudioContextCtor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

  if (!AudioContextCtor) {
    // Graceful fallback if AudioContext unavailable
    return {
      wavBlob: segments[0].blob,
      durationSec: 0,
      subtitles: [],
    };
  }

  const ctx = new AudioContextCtor();
  try {
    const decodedChunks: { pcm: Float32Array; text: string; pauseAfterSec: number }[] = [];

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const arrayBuf = await seg.blob.arrayBuffer();
      const audioBuffer = await ctx.decodeAudioData(arrayBuf.slice(0));

      // Mix down to mono
      let mono: Float32Array;
      if (audioBuffer.numberOfChannels === 1) {
        mono = audioBuffer.getChannelData(0);
      } else {
        const ch0 = audioBuffer.getChannelData(0);
        const ch1 = audioBuffer.getChannelData(1);
        mono = new Float32Array(audioBuffer.length);
        for (let k = 0; k < audioBuffer.length; k++) {
          mono[k] = (ch0[k] + ch1[k]) * 0.5;
        }
      }

      const resampled = resampleMono(mono, audioBuffer.sampleRate, targetRate);
      const smooth = applyEdgeFades(resampled, targetRate, 6);
      const isLast = i === segments.length - 1;
      const pauseAfterSec = isLast ? 0 : seg.isParagraphEnd ? paragraphPauseSec : sentencePauseSec;

      decodedChunks.push({
        pcm: smooth,
        text: seg.text,
        pauseAfterSec,
      });
    }

    const totalSamples = decodedChunks.reduce(
      (sum, item) => sum + item.pcm.length + Math.round(item.pauseAfterSec * targetRate),
      0
    );

    const merged = new Float32Array(totalSamples);
    const subtitles: SubtitleCue[] = [];
    let cursor = 0;

    for (let i = 0; i < decodedChunks.length; i++) {
      const item = decodedChunks[i];
      const startSec = cursor / targetRate;
      merged.set(item.pcm, cursor);
      cursor += item.pcm.length;
      const endSec = cursor / targetRate;

      subtitles.push({
        index: i + 1,
        startSec,
        endSec,
        text: item.text,
      });

      cursor += Math.round(item.pauseAfterSec * targetRate);
    }

    const wavBlob = encodeMonoPcm16Wav(merged, targetRate);
    return {
      wavBlob,
      durationSec: totalSamples / targetRate,
      subtitles,
    };
  } finally {
    await ctx.close().catch(() => {});
  }
}

function formatSrtTimestamp(seconds: number): string {
  const safe = Math.max(0, seconds);
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const ms = Math.round((safe - Math.floor(safe)) * 1000);
  const clampedMs = Math.min(999, ms);
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")},${String(clampedMs).padStart(3, "0")}`;
}

export function formatSrtContent(cues: SubtitleCue[]): string {
  return cues
    .map(
      (cue, idx) =>
        `${idx + 1}\n${formatSrtTimestamp(cue.startSec)} --> ${formatSrtTimestamp(cue.endSec)}\n${cue.text.trim()}\n`
    )
    .join("\n");
}

export function downloadSrtFile(voiceName: string, createdAt: number, cues: SubtitleCue[]): void {
  const srtText = formatSrtContent(cues);
  // Include UTF-8 BOM so Premiere Pro / CapCut / Windows Notepad read Vietnamese diacritics cleanly
  const blob = new Blob(["\uFEFF", srtText], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = buildDownloadFilename(voiceName, createdAt, "srt");
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
