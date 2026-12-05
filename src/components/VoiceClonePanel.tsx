import { ChangeEvent, DragEvent, FormEvent, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Cloud,
  Cpu,
  Loader2,
  Mic,
  Pause,
  Play,
  Sparkles,
  Square,
  Trash2,
  Upload,
} from "lucide-react";
import { TabId, TtsEngine, VoiceProfile } from "../types";
import { formatDuration } from "../lib/storage";
import { saveLocalAudioSample } from "../lib/localAudioDb";

interface AudioSample {
  id: string;
  file: File;
  url: string;
  source: "recorded" | "uploaded";
  durationSec?: number;
}

interface VoiceClonePanelProps {
  apiKey: string;
  isLocalServerConnected: boolean;
  onVoiceCloned: (profile: Omit<VoiceProfile, "id" | "createdAt">) => string;
  onUseProfile: (id: string) => void;
  onNavigateTab: (tab: TabId) => void;
}

const MAX_FILES_CLOUD = 5;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_RECORD_SECONDS = 180;

const READING_PROMPT_LOCAL_VI =
  "Xin chào, đây là bản thu mẫu giọng thật của tôi. Tôi đang đọc với nhịp điệu tự nhiên, rõ chữ và thoải mái để hệ thống AI trên máy tính học chính xác âm sắc giọng nói của mình.";

const READING_PROMPT_CLOUD_VI = `Xin chào, đây là bản thu mẫu dùng để tạo giọng đọc cá nhân của tôi. Tôi đang nói ở không gian yên tĩnh, với tốc độ tự nhiên và nhịp thở thoải mái như khi trò chuyện cùng bạn bè.

Mỗi buổi sáng, khi ánh nắng nhẹ bắt đầu len qua khung cửa sổ, một tách cà phê ấm luôn giúp tinh thần tỉnh táo hơn để bắt đầu ngày mới. Điều quan trọng nhất khi kể một câu chuyện không nằm ở việc nói thật nhanh, mà là biết nhấn nhá đúng chỗ, ngắt nghỉ hợp lý để người nghe cảm nhận rõ cảm xúc trong từng câu chữ.

Hy vọng giọng nói này sẽ giữ trọn nét mộc mạc, rõ ràng và gần gũi trong mọi kịch bản sắp tới.`;

function formatFileSize(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function pickRecorderMimeType(): string {
  if (typeof MediaRecorder === "undefined") return "";
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
    "audio/ogg",
  ];
  for (const type of candidates) {
    if (MediaRecorder.isTypeSupported(type)) {
      return type;
    }
  }
  return "";
}

export function VoiceClonePanel({
  apiKey,
  isLocalServerConnected,
  onVoiceCloned,
  onUseProfile,
  onNavigateTab,
}: VoiceClonePanelProps) {
  const [targetEngine, setTargetEngine] = useState<TtsEngine>("local");
  const [name, setName] = useState("");
  const [styleNote, setStyleNote] = useState("");
  const [refText, setRefText] = useState(READING_PROMPT_LOCAL_VI);
  const [removeNoise, setRemoveNoise] = useState(true);
  const [samples, setSamples] = useState<AudioSample[]>([]);
  const [showScript, setShowScript] = useState(true);

  const [isRecording, setIsRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [micLevel, setMicLevel] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [isCloning, setIsCloning] = useState(false);

  const [playingId, setPlayingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    type: "error" | "success";
    message: string;
    actionLabel?: string;
    actionTab?: TabId;
    clonedProfileId?: string;
  } | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const recordDurationRef = useRef(0);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const samplesRef = useRef<AudioSample[]>([]);
  samplesRef.current = samples;

  const maxAllowedFiles = targetEngine === "local" ? 1 : MAX_FILES_CLOUD;
  const activeReadingPrompt =
    targetEngine === "local" ? READING_PROMPT_LOCAL_VI : READING_PROMPT_CLOUD_VI;

  const stopMicResources = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    setMicLevel(0);
    setIsRecording(false);
  };

  useEffect(() => {
    return () => {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        mediaRecorderRef.current.stop();
      }
      stopMicResources();
      if (previewAudioRef.current) {
        previewAudioRef.current.pause();
      }
      for (const s of samplesRef.current) {
        URL.revokeObjectURL(s.url);
      }
    };
  }, []);

  const stopRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    } else {
      stopMicResources();
    }
  };

  const startRecording = async () => {
    if (samples.length >= maxAllowedFiles) {
      setNotice({
        type: "error",
        message:
          targetEngine === "local"
            ? "Chế độ Local AI dùng 1 mẫu giọng sạch (10–30 giây). Hãy xóa mẫu hiện tại nếu muốn thu lại."
            : `Đã đạt tối đa ${MAX_FILES_CLOUD} mẫu âm thanh. Hãy xóa bớt mẫu cũ nếu muốn thu thêm.`,
      });
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setNotice({
        type: "error",
        message:
          "Trình duyệt hiện tại không hỗ trợ thu âm micro. Bạn vẫn có thể tải file âm thanh (.wav, .mp3, .m4a) từ thiết bị.",
      });
      return;
    }

    setNotice(null);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      streamRef.current = stream;

      const mimeType = pickRecorderMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      chunksRef.current = [];
      recordDurationRef.current = 0;
      setRecordSeconds(0);

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        const finalType = recorder.mimeType || mimeType || "audio/webm";
        const baseType = finalType.split(";")[0];
        const ext = baseType.includes("mp4")
          ? "m4a"
          : baseType.includes("ogg")
            ? "ogg"
            : "webm";

        const blob = new Blob(chunksRef.current, { type: baseType });
        const recordedDuration = Math.max(1, recordDurationRef.current);

        stopMicResources();

        if (blob.size < 1024) {
          setNotice({
            type: "error",
            message: "Đoạn thu âm quá ngắn hoặc không thu được tiếng. Vui lòng thử thu lại.",
          });
          return;
        }

        if (blob.size > MAX_FILE_BYTES) {
          setNotice({
            type: "error",
            message: "Bản thu vượt quá giới hạn 10 MB. Hãy thu ngắn hơn.",
          });
          return;
        }

        const stamp = new Date();
        const fileName = `thu-am-${stamp.getHours().toString().padStart(2, "0")}${stamp
          .getMinutes()
          .toString()
          .padStart(2, "0")}${stamp.getSeconds().toString().padStart(2, "0")}.${ext}`;

        const file = new File([blob], fileName, { type: baseType });
        const url = URL.createObjectURL(file);

        setSamples((prev) => [
          ...prev,
          {
            id: `rec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            file,
            url,
            source: "recorded",
            durationSec: recordedDuration,
          },
        ]);
      };

      try {
        const AudioContextCtor =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioContextCtor) {
          const audioCtx = new AudioContextCtor();
          audioCtxRef.current = audioCtx;
          const source = audioCtx.createMediaStreamSource(stream);
          const analyser = audioCtx.createAnalyser();
          analyser.fftSize = 256;
          source.connect(analyser);

          const dataArray = new Uint8Array(analyser.frequencyBinCount);
          const tick = () => {
            analyser.getByteTimeDomainData(dataArray);
            let sum = 0;
            for (let i = 0; i < dataArray.length; i++) {
              const v = (dataArray[i] - 128) / 128;
              sum += v * v;
            }
            const rms = Math.sqrt(sum / dataArray.length);
            setMicLevel(Math.min(100, Math.round(rms * 320)));
            rafRef.current = window.requestAnimationFrame(tick);
          };
          rafRef.current = window.requestAnimationFrame(tick);
        }
      } catch {
        // Optional meter
      }

      mediaRecorderRef.current = recorder;
      recorder.start(250);
      setIsRecording(true);

      timerRef.current = window.setInterval(() => {
        recordDurationRef.current += 1;
        setRecordSeconds(recordDurationRef.current);
        if (recordDurationRef.current >= MAX_RECORD_SECONDS) {
          stopRecording();
        }
      }, 1000);
    } catch {
      stopMicResources();
      setNotice({
        type: "error",
        message:
          "Không thể truy cập micro. Hãy cấp quyền micro cho trình duyệt hoặc tải file âm thanh từ máy tính.",
      });
    }
  };

  const addUploadedFiles = (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    const availableSlots = maxAllowedFiles - samples.length;
    if (availableSlots <= 0) {
      setNotice({
        type: "error",
        message:
          targetEngine === "local"
            ? "Chế độ Local AI sử dụng 1 tệp mẫu giọng chuẩn. Hãy xóa tệp cũ trước khi chọn tệp mới."
            : `Chỉ hỗ trợ tối đa ${MAX_FILES_CLOUD} tệp mẫu cho mỗi lần nhân bản giọng.`,
      });
      return;
    }

    const errors: string[] = [];
    const accepted: AudioSample[] = [];

    for (const file of incoming.slice(0, availableSlots)) {
      const lower = file.name.toLowerCase();
      const validExt = /\.(mp3|wav|m4a|ogg|webm|flac|aac|mp4)$/.test(lower);
      const validMime = file.type.startsWith("audio/") || file.type === "video/webm";

      if (!validExt && !validMime) {
        errors.push(`“${file.name}” không phải định dạng âm thanh hợp lệ.`);
        continue;
      }

      if (file.size > MAX_FILE_BYTES) {
        errors.push(`“${file.name}” vượt quá giới hạn 10 MB.`);
        continue;
      }

      accepted.push({
        id: `file-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        file,
        url: URL.createObjectURL(file),
        source: "uploaded",
      });
    }

    if (accepted.length > 0) {
      setSamples((prev) => [...prev, ...accepted]);
    }

    if (errors.length > 0) {
      setNotice({ type: "error", message: errors[0] });
    } else {
      setNotice(null);
    }
  };

  const handleFileInput = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      addUploadedFiles(e.target.files);
      e.target.value = "";
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files) {
      addUploadedFiles(e.dataTransfer.files);
    }
  };

  const handleRemoveSample = (id: string) => {
    if (playingId === id && previewAudioRef.current) {
      previewAudioRef.current.pause();
      setPlayingId(null);
    }
    setSamples((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target) URL.revokeObjectURL(target.url);
      return prev.filter((item) => item.id !== id);
    });
  };

  const togglePlaySample = (sample: AudioSample) => {
    if (playingId === sample.id) {
      previewAudioRef.current?.pause();
      setPlayingId(null);
      return;
    }

    if (previewAudioRef.current) {
      previewAudioRef.current.pause();
    }

    const audio = new Audio(sample.url);
    previewAudioRef.current = audio;
    audio.onended = () => setPlayingId(null);
    audio.onerror = () => setPlayingId(null);
    audio
      .play()
      .then(() => setPlayingId(sample.id))
      .catch(() => setPlayingId(null));
  };

  const clearSamples = () => {
    if (previewAudioRef.current) {
      previewAudioRef.current.pause();
      setPlayingId(null);
    }
    for (const s of samples) {
      URL.revokeObjectURL(s.url);
    }
    setSamples([]);
  };

  const handleCloneSubmit = async (e: FormEvent) => {
    e.preventDefault();

    if (isRecording) {
      setNotice({
        type: "error",
        message: "Vui lòng dừng thu âm trước khi lưu mẫu giọng.",
      });
      return;
    }

    const cleanName = name.trim();
    if (!cleanName) {
      setNotice({
        type: "error",
        message: "Vui lòng đặt tên gợi nhớ cho giọng AI của bạn (VD: Giọng của tôi - Offline).",
      });
      return;
    }

    if (samples.length === 0) {
      setNotice({
        type: "error",
        message: "Vui lòng thu âm trực tiếp hoặc tải lên ít nhất 1 tệp mẫu giọng nói.",
      });
      return;
    }

    // Mode 1: Save Offline Local AI Profile directly into browser IndexedDB
    if (targetEngine === "local") {
      setIsCloning(true);
      setNotice(null);

      try {
        const primarySample = samples[0];
        const sampleKey = `local-sample-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        await saveLocalAudioSample(sampleKey, primarySample.file, primarySample.file.name);

        const newProfileId = onVoiceCloned({
          name: cleanName,
          voiceId: sampleKey,
          styleNote: styleNote.trim() || "Giọng AI cá nhân (Chạy offline trên máy tính)",
          engine: "local",
          localSampleKey: sampleKey,
          localSampleName: primarySample.file.name,
          refText: refText.trim(),
        });

        clearSamples();
        setName("");
        setStyleNote("");

        setNotice({
          type: "success",
          message: isLocalServerConnected
            ? `Đã lưu hồ sơ giọng Offline “${cleanName}” ngay trên thiết bị. Bạn có thể đọc mọi kịch bản ngay bây giờ!`
            : `Đã lưu mẫu giọng Offline “${cleanName}” ngay trên trình duyệt. Hãy bật máy chủ Local (XTTS-v2 / F5-TTS) ở tab Cài Đặt API để bắt đầu tổng hợp giọng đọc.`,
          clonedProfileId: newProfileId,
          actionTab: isLocalServerConnected ? undefined : "settings",
          actionLabel: isLocalServerConnected ? undefined : "Tải & chạy máy chủ Local",
        });
      } catch {
        setNotice({
          type: "error",
          message: "Không thể lưu mẫu âm thanh vào bộ nhớ cục bộ của trình duyệt. Vui lòng thử lại.",
        });
      } finally {
        setIsCloning(false);
      }
      return;
    }

    // Mode 2: ElevenLabs Cloud Instant Voice Cloning
    if (!apiKey.trim()) {
      setNotice({
        type: "error",
        message: "Chưa có ElevenLabs API Key. Vui lòng nhập khóa API trước khi nhân bản trên ElevenLabs.",
        actionLabel: "Mở Cài Đặt API",
        actionTab: "settings",
      });
      return;
    }

    setIsCloning(true);
    setNotice(null);

    try {
      const formData = new FormData();
      formData.append("apiKey", apiKey.trim());
      formData.append("name", cleanName);
      formData.append("description", styleNote.trim());
      formData.append("removeBackgroundNoise", removeNoise ? "true" : "false");

      for (const sample of samples) {
        formData.append("files", sample.file, sample.file.name);
      }

      const response = await fetch("/api/elevenlabs/clone", {
        method: "POST",
        body: formData,
      });

      const data = await response.json();
      if (!response.ok) {
        setNotice({
          type: "error",
          message: data?.error || "Không thể nhân bản giọng nói trên ElevenLabs.",
          actionLabel:
            data?.code === "INVALID_API_KEY" || data?.code === "MISSING_API_KEY"
              ? "Kiểm tra API Key"
              : undefined,
          actionTab:
            data?.code === "INVALID_API_KEY" || data?.code === "MISSING_API_KEY"
              ? "settings"
              : undefined,
        });
        return;
      }

      const newProfileId = onVoiceCloned({
        name: data.name || cleanName,
        voiceId: data.voiceId,
        styleNote: data.styleNote || styleNote.trim() || "Giọng AI nhân bản trực tiếp",
        engine: "elevenlabs",
      });

      clearSamples();
      setName("");
      setStyleNote("");

      setNotice({
        type: "success",
        message: `Đã nhân bản giọng “${data.name || cleanName}” trên ElevenLabs (Voice ID: ${data.voiceId}) và lưu vào hồ sơ.`,
        clonedProfileId: newProfileId,
      });
    } catch {
      setNotice({
        type: "error",
        message: "Lỗi kết nối máy chủ khi tải mẫu giọng lên ElevenLabs. Vui lòng thử lại.",
      });
    } finally {
      setIsCloning(false);
    }
  };

  return (
    <form onSubmit={handleCloneSubmit} className="flex flex-col gap-4">
      <div>
        <h1 className="text-lg font-semibold text-[#F1F3F5]">Nhân bản giọng thật thành AI</h1>
        <p className="text-xs text-[#949CA9] mt-1 leading-relaxed">
          Chọn lưu mẫu chạy Offline hoàn toàn trên GPU máy tính (XTTS-v2 / F5-TTS) hoặc nhân bản qua ElevenLabs Cloud.
        </p>
      </div>

      {/* Engine target selector */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => {
            setTargetEngine("local");
            setNotice(null);
            if (samples.length > 1) {
              const keep = samples[0];
              for (const extra of samples.slice(1)) URL.revokeObjectURL(extra.url);
              setSamples([keep]);
            }
          }}
          className={`p-3 rounded-xl border text-left transition-colors cursor-pointer ${
            targetEngine === "local"
              ? "bg-amber-500/[0.1] border-amber-500/50 text-[#F1F3F5]"
              : "bg-[#0B0D11] border-white/[0.08] text-[#949CA9] hover:border-white/[0.18]"
          }`}
        >
          <div className="flex items-center gap-1.5 text-xs font-semibold">
            <Cpu className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span className="truncate">Local AI (Offline)</span>
          </div>
          <p className="text-[11px] text-[#858E9E] mt-1 leading-snug">
            XTTS-v2 / F5-TTS · Không cần API ngoài
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setTargetEngine("elevenlabs");
            setNotice(null);
          }}
          className={`p-3 rounded-xl border text-left transition-colors cursor-pointer ${
            targetEngine === "elevenlabs"
              ? "bg-amber-500/[0.1] border-amber-500/50 text-[#F1F3F5]"
              : "bg-[#0B0D11] border-white/[0.08] text-[#949CA9] hover:border-white/[0.18]"
          }`}
        >
          <div className="flex items-center gap-1.5 text-xs font-semibold">
            <Cloud className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span className="truncate">ElevenLabs Cloud</span>
          </div>
          <p className="text-[11px] text-[#858E9E] mt-1 leading-snug">
            Instant Clone · Cần gói Starter+
          </p>
        </button>
      </div>

      {/* Name & Style Note */}
      <div className="flex flex-col gap-1.5">
        <label htmlFor="clone-voice-name" className="text-xs font-medium text-[#D4D8E0]">
          Tên hồ sơ giọng AI
        </label>
        <input
          id="clone-voice-name"
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={
            targetEngine === "local"
              ? "VD: Giọng của tôi (Offline GPU)"
              : "VD: Giọng của tôi - Podcast"
          }
          maxLength={80}
          className="h-11 px-3.5 rounded-lg bg-[#0B0D11] border border-white/[0.12] focus:border-amber-500 focus:outline-none text-sm text-[#F1F3F5] placeholder:text-[#5B6373]"
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="clone-style-note" className="text-xs font-medium text-[#D4D8E0]">
          Ghi chú phong cách (tùy chọn)
        </label>
        <input
          id="clone-style-note"
          type="text"
          value={styleNote}
          onChange={(e) => setStyleNote(e.target.value)}
          placeholder="VD: Trầm ấm, rõ chữ, dùng cho video đào tạo & review"
          maxLength={240}
          className="h-11 px-3.5 rounded-lg bg-[#0B0D11] border border-white/[0.12] focus:border-amber-500 focus:outline-none text-sm text-[#F1F3F5] placeholder:text-[#5B6373]"
        />
      </div>

      {/* Built-in Microphone Recorder */}
      <div className="bg-[#0B0D11] border border-white/[0.1] rounded-xl p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[#F1F3F5]">
            Cách 1: Thu âm trực tiếp bằng micro
          </span>
          <span className="text-xs font-mono tabular-nums text-[#949CA9]">
            {isRecording
              ? formatDuration(recordSeconds)
              : targetEngine === "local"
                ? "Khuyên dùng 10s–25s"
                : "Khuyên dùng 45s–90s"}
          </span>
        </div>

        <div className="flex items-center gap-3">
          {!isRecording ? (
            <button
              type="button"
              onClick={startRecording}
              disabled={isCloning || samples.length >= maxAllowedFiles}
              className="h-10 px-4 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] disabled:opacity-45 border border-white/[0.12] text-xs font-semibold text-[#F1F3F5] inline-flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Mic className="w-4 h-4 text-amber-400" />
              <span>Bắt đầu thu âm</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={stopRecording}
              className="h-10 px-4 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              <span>Dừng & Lưu mẫu</span>
            </button>
          )}

          <div className="flex-1 flex flex-col gap-1">
            <div className="w-full h-2 rounded-full bg-white/[0.08] overflow-hidden">
              <div
                className={`h-full rounded-full transition-[width] duration-75 ${
                  isRecording ? "bg-amber-500" : "bg-white/[0.12]"
                }`}
                style={{ width: `${isRecording ? Math.max(6, micLevel) : 0}%` }}
              />
            </div>
            <span className="text-[11px] text-[#788191]">
              {isRecording
                ? recordSeconds < (targetEngine === "local" ? 10 : 30)
                  ? "Đang thu... Hãy đọc rõ ràng, đều giọng"
                  : "Độ dài mẫu đã rất tốt — bạn có thể bấm Dừng"
                : "Đọc trong phòng yên tĩnh, không tạp âm hay nhạc nền"}
            </span>
          </div>
        </div>

        <div className="pt-2 border-t border-white/[0.06]">
          <button
            type="button"
            onClick={() => setShowScript((prev) => !prev)}
            className="w-full flex items-center justify-between text-xs text-[#949CA9] hover:text-[#F1F3F5] transition-colors cursor-pointer"
          >
            <span className="inline-flex items-center gap-1.5 font-medium">
              <BookOpen className="w-3.5 h-3.5 text-amber-400" />
              <span>Đoạn văn mẫu gợi ý để đọc khi thu</span>
            </span>
            {showScript ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>

          {showScript && (
            <p className="mt-2.5 text-xs text-[#B8C0CC] leading-relaxed whitespace-pre-line bg-[#12151C] border border-white/[0.06] rounded-lg p-3">
              {activeReadingPrompt}
            </p>
          )}
        </div>
      </div>

      {/* File Upload Dropzone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        className={`rounded-xl border border-dashed p-4 text-center transition-colors ${
          isDragging
            ? "border-amber-500 bg-amber-500/[0.08]"
            : "border-white/[0.14] bg-[#0B0D11] hover:border-white/[0.25]"
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="audio/*,.mp3,.wav,.m4a,.ogg,.webm,.flac"
          multiple={targetEngine === "elevenlabs"}
          onChange={handleFileInput}
          className="hidden"
        />
        <div className="flex flex-col items-center gap-2">
          <Upload className="w-4 h-4 text-amber-400" />
          <p className="text-xs font-medium text-[#D4D8E0]">
            Cách 2: Kéo thả hoặc chọn file ghi âm mẫu
          </p>
          <p className="text-[11px] text-[#788191] font-mono tabular-nums">
            WAV, MP3, M4A, WebM · Tối đa {maxAllowedFiles} tệp (≤ 10MB)
          </p>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={isCloning || samples.length >= maxAllowedFiles}
            className="mt-1 h-9 px-3.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-45 border border-white/[0.1] text-xs font-medium text-[#F1F3F5] transition-colors cursor-pointer"
          >
            Chọn tệp từ thiết bị
          </button>
        </div>
      </div>

      {/* Ready Samples List */}
      {samples.length > 0 && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between text-xs text-[#949CA9]">
            <span className="font-medium text-[#D4D8E0]">Mẫu giọng đã sẵn sàng</span>
            <span className="font-mono tabular-nums">
              {samples.length}/{maxAllowedFiles} tệp
            </span>
          </div>

          <div className="bg-[#0B0D11] border border-white/[0.08] rounded-xl divide-y divide-white/[0.06]">
            {samples.map((sample) => {
              const isPlaying = playingId === sample.id;
              return (
                <div key={sample.id} className="px-3 py-2.5 flex items-center justify-between gap-2.5">
                  <button
                    type="button"
                    onClick={() => togglePlaySample(sample)}
                    aria-label={isPlaying ? "Dừng nghe thử" : "Nghe thử mẫu giọng"}
                    className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                      isPlaying
                        ? "bg-amber-500 text-[#0B0D11]"
                        : "bg-white/[0.07] text-[#D4D8E0] hover:bg-white/[0.14]"
                    }`}
                  >
                    {isPlaying ? (
                      <Pause className="w-3.5 h-3.5 fill-current" />
                    ) : (
                      <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                    )}
                  </button>

                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium text-[#F1F3F5] truncate">{sample.file.name}</p>
                    <div className="flex items-center gap-1.5 text-[11px] text-[#858E9E] font-mono tabular-nums">
                      <span>{sample.source === "recorded" ? "Thu trực tiếp" : "Tệp tải lên"}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatFileSize(sample.file.size)}</span>
                      {sample.durationSec !== undefined && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{formatDuration(sample.durationSec)}</span>
                        </>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleRemoveSample(sample.id)}
                    aria-label="Xóa mẫu này"
                    className="p-1.5 rounded-md text-[#858E9E] hover:text-red-300 hover:bg-red-950/40 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Engine-specific field */}
      {targetEngine === "local" ? (
        <div className="flex flex-col gap-1.5">
          <label htmlFor="clone-ref-text" className="text-xs font-medium text-[#D4D8E0]">
            Lời thoại chính xác trong file mẫu (giúp F5-TTS đọc chuẩn hơn)
          </label>
          <textarea
            id="clone-ref-text"
            value={refText}
            onChange={(e) => setRefText(e.target.value)}
            rows={2}
            placeholder="Nhập đúng nội dung bạn vừa đọc trong file mẫu (để trống nếu dùng XTTS-v2)..."
            className="px-3.5 py-2 rounded-lg bg-[#0B0D11] border border-white/[0.12] focus:border-amber-500 focus:outline-none text-xs text-[#F1F3F5] placeholder:text-[#5B6373] resize-none leading-relaxed"
          />
        </div>
      ) : (
        <label className="flex items-start gap-2.5 text-xs text-[#C8CDD6] cursor-pointer select-none">
          <input
            type="checkbox"
            checked={removeNoise}
            onChange={(e) => setRemoveNoise(e.target.checked)}
            className="mt-0.5 accent-amber-500 w-4 h-4 rounded cursor-pointer"
          />
          <span className="leading-snug">
            Tự động lọc tạp âm nền (khuyên bật nếu thu âm tại nhà không có phòng cách âm)
          </span>
        </label>
      )}

      {/* Notice / Error / Success Banner */}
      {notice && (
        <div
          role="status"
          className={`flex flex-col gap-2 px-3.5 py-3 rounded-xl border text-xs leading-relaxed ${
            notice.type === "error"
              ? "bg-red-950/35 border-red-500/30 text-red-200"
              : "bg-emerald-950/30 border-emerald-500/25 text-emerald-200"
          }`}
        >
          <div className="flex items-start gap-2">
            {notice.type === "error" ? (
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
            ) : (
              <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            )}
            <span>{notice.message}</span>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {notice.clonedProfileId && (
              <button
                type="button"
                onClick={() => onUseProfile(notice.clonedProfileId!)}
                className="h-8 px-3 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0B0D11] text-xs font-semibold transition-colors cursor-pointer"
              >
                Dùng giọng này đọc kịch bản →
              </button>
            )}
            {notice.actionTab && notice.actionLabel && (
              <button
                type="button"
                onClick={() => onNavigateTab(notice.actionTab!)}
                className="text-xs font-semibold text-amber-400 hover:text-amber-300 underline underline-offset-4 cursor-pointer"
              >
                {notice.actionLabel}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Submit CTA */}
      <button
        type="submit"
        disabled={isCloning || isRecording || samples.length === 0}
        className="w-full h-11 px-4 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-45 disabled:pointer-events-none text-[#0B0D11] text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
      >
        {isCloning ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>
              {targetEngine === "local"
                ? "Đang lưu mẫu giọng Offline..."
                : "Đang nhân bản giọng trên ElevenLabs..."}
            </span>
          </>
        ) : (
          <>
            <Sparkles className="w-4 h-4" />
            <span>
              {targetEngine === "local"
                ? "Lưu giọng AI Offline (Local)"
                : "Nhân bản giọng & Lưu hồ sơ"}
            </span>
          </>
        )}
      </button>

      <p className="text-[11px] text-[#788191] leading-relaxed">
        {targetEngine === "local"
          ? "Mẫu giọng chỉ lưu ngay trong bộ nhớ trình duyệt của bạn (IndexedDB) và gửi trực tiếp tới máy chủ Python chạy offline trên máy tính — không đi qua bất kỳ máy chủ bên thứ ba nào."
          : "Instant Voice Cloning trên ElevenLabs yêu cầu gói Starter trở lên. Giọng tạo xong sẽ tự động lưu vào trình duyệt."}
      </p>
    </form>
  );
}
