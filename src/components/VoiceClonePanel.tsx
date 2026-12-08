import { ChangeEvent, DragEvent, FormEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Cloud,
  Cpu,
  GraduationCap,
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
import { formatDuration, normalizeLocalServerUrl } from "../lib/storage";
import { saveLocalAudioSamples } from "../lib/localAudioDb";

interface AudioSample {
  id: string;
  file: File;
  url: string;
  source: "recorded" | "uploaded";
  durationSec?: number;
}

interface VoiceClonePanelProps {
  apiKey: string;
  localServerUrl: string;
  isLocalServerConnected: boolean;
  onVoiceCloned: (profile: Omit<VoiceProfile, "id" | "createdAt">) => string;
  onUseProfile: (id: string) => void;
  onNavigateTab: (tab: TabId) => void;
}

const MAX_FILES_LOCAL = 8;
const MAX_FILES_CLOUD = 5;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_RECORD_SECONDS = 180;

interface TrainingPromptItem {
  id: string;
  label: string;
  text: string;
}

const LOCAL_TRAINING_PROMPTS: TrainingPromptItem[] = [
  {
    id: "story",
    label: "1. Kể chuyện",
    text: "Xin chào, đây là bản thu mẫu giọng thật của tôi. Tôi đang nói ở không gian yên tĩnh, tốc độ vừa phải và ngắt nghỉ tự nhiên để AI học chính xác âm sắc trầm bổng của giọng mình.",
  },
  {
    id: "news",
    label: "2. Bản tin rõ chữ",
    text: "Sáng hôm nay, công nghệ trí tuệ nhân tạo tiếp tục mang lại nhiều thay đổi tích cực cho công việc sáng tạo nội dung. Khi phát âm từng từ rõ ràng, người nghe sẽ dễ dàng nắm bắt trọn vẹn thông điệp.",
  },
  {
    id: "qa",
    label: "3. Hỏi đáp & Ngữ điệu",
    text: "Bạn đã bao giờ tự hỏi vì sao cùng một câu nói nhưng cách nhấn nhá khác nhau lại tạo ra cảm xúc hoàn toàn khác chưa? Thật bất ngờ phải không nào! Chỉ cần thả lỏng giọng nói là mọi thứ sẽ tự nhiên hơn rất nhiều.",
  },
  {
    id: "emphasis",
    label: "4. Nhấn mạnh",
    text: "Điều quan trọng nhất không phải là nói thật nhanh, mà là giữ được nhịp thở đều đặn, phát âm chuẩn thanh điệu tiếng Việt và đặt cảm xúc vào đúng những từ khóa then chốt.",
  },
  {
    id: "daily",
    label: "5. Đời thường & Số",
    text: "Chào bạn nhé, hôm nay là ngày 15 tháng 8, mình vừa hoàn thành 3 dự án quan trọng và còn khoảng 45 phút nữa là đến giờ nghỉ trưa. Chúc bạn có một ngày làm việc thật hiệu quả và nhiều năng lượng!",
  },
];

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
  localServerUrl,
  isLocalServerConnected,
  onVoiceCloned,
  onUseProfile,
  onNavigateTab,
}: VoiceClonePanelProps) {
  const [targetEngine, setTargetEngine] = useState<TtsEngine>("local");
  const [name, setName] = useState("");
  const [styleNote, setStyleNote] = useState("");
  const [selectedPromptIdx, setSelectedPromptIdx] = useState(0);
  const [refText, setRefText] = useState(LOCAL_TRAINING_PROMPTS[0].text);
  const [studioRawMic, setStudioRawMic] = useState(true);
  const [removeNoise, setRemoveNoise] = useState(true);
  const [samples, setSamples] = useState<AudioSample[]>([]);
  const [showScript, setShowScript] = useState(true);
  const [showDeepTrainInfo, setShowDeepTrainInfo] = useState(false);

  const [isRecording, setIsRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [micLevel, setMicLevel] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [isCloning, setIsCloning] = useState(false);
  const [cloningPhase, setCloningPhase] = useState<string>("");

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

  const maxAllowedFiles = targetEngine === "local" ? MAX_FILES_LOCAL : MAX_FILES_CLOUD;
  const activeReadingPrompt =
    targetEngine === "local"
      ? LOCAL_TRAINING_PROMPTS[selectedPromptIdx]?.text || LOCAL_TRAINING_PROMPTS[0].text
      : READING_PROMPT_CLOUD_VI;

  const totalKnownDurationSec = useMemo(
    () => samples.reduce((acc, item) => acc + (item.durationSec || 0), 0),
    [samples]
  );

  const trainingCoverage = useMemo(() => {
    const count = samples.length;
    if (count === 0) return null;
    if (count >= 4 || totalKnownDurationSec >= 55) {
      return {
        tier: "optimal" as const,
        label: "Độ phủ đa ngữ điệu: Tốt nhất cho Local AI",
        hint: "Đủ dữ liệu để máy chủ v1.5 lọc tạp âm, gộp đặc trưng đa mẫu và lưu hồ sơ .pt sát giọng thật.",
      };
    }
    if (count >= 2 || totalKnownDurationSec >= 25) {
      return {
        tier: "good" as const,
        label: "Độ phủ giọng: Khá tốt",
        hint: "Khuyên thu thêm 1–2 đoạn khác ngữ điệu (hỏi đáp / nhấn mạnh) để giọng đọc bớt đều và giống thật hơn.",
      };
    }
    return {
      tier: "basic" as const,
      label: "Độ phủ giọng: Mới có 1 mẫu (Sơ bộ)",
      hint: "Chỉ 1 mẫu ngắn thường khiến giọng AI giống thấp. Hãy thu thêm 2–4 đoạn mẫu khác nhau để AI học đủ thanh điệu.",
    };
  }, [samples.length, totalKnownDurationSec]);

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
        message: `Đã đạt tối đa ${maxAllowedFiles} mẫu âm thanh. Hãy xóa bớt mẫu cũ nếu muốn thu thêm.`,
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

    const useRawStudio = targetEngine === "local" && studioRawMic;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: useRawStudio
          ? {
              echoCancellation: false,
              noiseSuppression: false,
              autoGainControl: false,
              channelCount: 1,
            }
          : {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
      });
      streamRef.current = stream;

      const mimeType = pickRecorderMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 128000 })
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
        const clipNum = samplesRef.current.length + 1;
        const fileName = `mau-giong-${clipNum}-${stamp.getHours().toString().padStart(2, "0")}${stamp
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

        // Auto-advance to the next training prompt so the user can record diverse tones effortlessly
        if (targetEngine === "local") {
          setSelectedPromptIdx((prev) => (prev + 1) % LOCAL_TRAINING_PROMPTS.length);
        }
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
        message: `Chỉ hỗ trợ tối đa ${maxAllowedFiles} tệp mẫu cho mỗi hồ sơ giọng. Hãy xóa bớt tệp cũ trước khi thêm mới.`,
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
        message: "Vui lòng dừng thu âm trước khi lưu & huấn luyện giọng.",
      });
      return;
    }

    const cleanName = name.trim();
    if (!cleanName) {
      setNotice({
        type: "error",
        message: "Vui lòng đặt tên gợi nhớ cho giọng AI của bạn (VD: Giọng của tôi - Chuẩn Studio).",
      });
      return;
    }

    if (samples.length === 0) {
      setNotice({
        type: "error",
        message: "Vui lòng thu âm trực tiếp hoặc tải lên ít nhất 1 tệp mẫu giọng nói (khuyên dùng 3–5 tệp).",
      });
      return;
    }

    // Mode 1: Local AI Multi-Sample Voice Training + IndexedDB Save
    if (targetEngine === "local") {
      setIsCloning(true);
      setCloningPhase("Đang lưu toàn bộ mẫu giọng vào trình duyệt...");
      setNotice(null);

      try {
        const sampleKey = `local-sample-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const entries = samples.map((s) => ({
          blob: s.file,
          fileName: s.file.name,
          mimeType: s.file.type || "audio/webm",
        }));

        await saveLocalAudioSamples(sampleKey, entries);

        const sampleSummaryLabel =
          samples.length > 1
            ? `${samples.length} mẫu huấn luyện (${samples[0].file.name} +${samples.length - 1})`
            : samples[0].file.name;

        let trainedOnServer = false;
        let serverNeedsUpgrade = false;
        let serverTrainNote = "";

        const baseUrl = normalizeLocalServerUrl(localServerUrl);
        if (isLocalServerConnected && baseUrl) {
          setCloningPhase(
            `Đang lọc tạp âm & huấn luyện đặc trưng giọng (${samples.length} mẫu) trên máy Local...`
          );
          const controller = new AbortController();
          const timeoutId = window.setTimeout(() => controller.abort(), 90_000);
          try {
            const fd = new FormData();
            fd.append("voice_id", sampleKey);
            for (const item of samples) {
              fd.append("speaker_wav", item.file, item.file.name);
            }

            const trainRes = await fetch(`${baseUrl}/train-voice`, {
              method: "POST",
              body: fd,
              signal: controller.signal,
            });
            window.clearTimeout(timeoutId);

            if (trainRes.ok) {
              const trainData = await trainRes.json().catch(() => null);
              trainedOnServer = true;
              const cleanedCount =
                typeof trainData?.samplesProcessed === "number"
                  ? trainData.samplesProcessed
                  : samples.length;
              const secs =
                typeof trainData?.elapsedSec === "number" ? ` trong ${trainData.elapsedSec}s` : "";
              serverTrainNote = `Đã lọc sạch & huấn luyện hồ sơ giọng (.pt) từ ${cleanedCount} mẫu${secs} trên máy tính của bạn!`;
            } else if (trainRes.status === 404 || trainRes.status === 405) {
              serverNeedsUpgrade = true;
            }
          } catch {
            // Gracefully fall back — samples are already persisted in IndexedDB and will train on first TTS call
            window.clearTimeout(timeoutId);
          }
        }

        const newProfileId = onVoiceCloned({
          name: cleanName,
          voiceId: sampleKey,
          styleNote:
            styleNote.trim() ||
            `Giọng AI cá nhân (${samples.length} mẫu ${trainedOnServer ? "đã huấn luyện .pt" : "Offline"})`,
          engine: "local",
          localSampleKey: sampleKey,
          localSampleName: sampleSummaryLabel,
          refText: refText.trim(),
        });

        clearSamples();
        setName("");
        setStyleNote("");
        setSelectedPromptIdx(0);

        if (trainedOnServer) {
          setNotice({
            type: "success",
            message: `Hoàn tất hồ sơ “${cleanName}” — ${serverTrainNote} Hãy nhấn dùng ngay để thử đọc kịch bản.`,
            clonedProfileId: newProfileId,
          });
        } else if (serverNeedsUpgrade) {
          setNotice({
            type: "success",
            message: `Đã lưu ${entries.length} mẫu giọng “${cleanName}” vào trình duyệt. Máy chủ Local hiện tại là bản cũ chưa có tính năng Training đa mẫu — hãy tải bản mới local_voice_server_v1_5.py ở tab Cài Đặt API để tăng mạnh độ giống giọng thật.`,
            clonedProfileId: newProfileId,
            actionTab: "settings",
            actionLabel: "Tải local_voice_server_v1_5.py",
          });
        } else if (isLocalServerConnected) {
          setNotice({
            type: "success",
            message: `Đã lưu ${entries.length} mẫu giọng “${cleanName}” trên trình duyệt. Máy chủ Local v1.5 sẽ tự động lọc sạch và trích xuất hồ sơ giọng (.pt) ngay ở lần đọc đầu tiên.`,
            clonedProfileId: newProfileId,
          });
        } else {
          setNotice({
            type: "success",
            message: `Đã lưu ${entries.length} mẫu giọng Offline “${cleanName}” trên trình duyệt. Hãy tải và chạy local_voice_server_v1_5.py ở tab Cài Đặt API để huấn luyện và đọc giọng của bạn.`,
            clonedProfileId: newProfileId,
            actionTab: "settings",
            actionLabel: "Tải & chạy máy chủ Local v1.5",
          });
        }
      } catch {
        setNotice({
          type: "error",
          message: "Không thể lưu mẫu âm thanh vào bộ nhớ cục bộ của trình duyệt. Vui lòng thử lại.",
        });
      } finally {
        setIsCloning(false);
        setCloningPhase("");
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
    setCloningPhase("Đang nhân bản giọng trên ElevenLabs...");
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
      setCloningPhase("");
    }
  };

  return (
    <form onSubmit={handleCloneSubmit} className="flex flex-col gap-4">
      <div>
        <h1 className="text-lg font-semibold text-[#F1F3F5]">Huấn luyện & Nhân bản giọng thật</h1>
        <p className="text-xs text-[#949CA9] mt-1 leading-relaxed">
          Thu 3–8 đoạn mẫu đa ngữ điệu để máy chủ Local v1.5 lọc tạp âm, gộp đặc trưng giọng nói và lưu hồ sơ riêng (.pt), hoặc nhân bản qua ElevenLabs Cloud.
        </p>
      </div>

      {/* Engine target selector */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => {
            setTargetEngine("local");
            setNotice(null);
          }}
          className={`p-3 rounded-xl border text-left transition-colors cursor-pointer ${
            targetEngine === "local"
              ? "bg-amber-500/[0.1] border-amber-500/50 text-[#F1F3F5]"
              : "bg-[#0B0D11] border-white/[0.08] text-[#949CA9] hover:border-white/[0.18]"
          }`}
        >
          <div className="flex items-center gap-1.5 text-xs font-semibold">
            <Cpu className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span className="truncate">Local AI (Training đa mẫu)</span>
          </div>
          <p className="text-[11px] text-[#858E9E] mt-1 leading-snug">
            Tối đa 8 mẫu · Lưu hồ sơ .pt Offline
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setTargetEngine("elevenlabs");
            setNotice(null);
            if (samples.length > MAX_FILES_CLOUD) {
              const keep = samples.slice(0, MAX_FILES_CLOUD);
              for (const extra of samples.slice(MAX_FILES_CLOUD)) URL.revokeObjectURL(extra.url);
              setSamples(keep);
            }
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
            IVC / PVC · Cần gói trả phí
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
              ? "VD: Giọng thật của tôi (Training 5 mẫu)"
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
            Cách 1: Thu âm nhiều đoạn mẫu trực tiếp
          </span>
          <span className="text-xs font-mono tabular-nums text-[#949CA9]">
            {isRecording
              ? formatDuration(recordSeconds)
              : targetEngine === "local"
                ? "3–5 đoạn × 15–25s"
                : "Khuyên dùng 45s–90s"}
          </span>
        </div>

        {/* Studio Raw Mic toggle for Local AI */}
        {targetEngine === "local" && (
          <label className="flex items-start gap-2 text-[11px] text-[#B8C0CC] bg-[#12151C] border border-white/[0.06] rounded-lg p-2.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={studioRawMic}
              onChange={(e) => setStudioRawMic(e.target.checked)}
              disabled={isRecording}
              className="mt-0.5 accent-amber-500 w-3.5 h-3.5 rounded cursor-pointer shrink-0"
            />
            <span className="leading-snug">
              <strong className="text-[#F1F3F5] font-medium">Chế độ Micro Studio (khuyên bật):</strong>{" "}
              Tắt bộ nén giọng cuộc gọi của trình duyệt để giữ nguyên âm sắc giọng thật của bạn (nhớ thu ở phòng yên tĩnh).
            </span>
          </label>
        )}

        <div className="flex items-center gap-3">
          {!isRecording ? (
            <button
              type="button"
              onClick={startRecording}
              disabled={isCloning || samples.length >= maxAllowedFiles}
              className="h-10 px-4 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] disabled:opacity-45 border border-white/[0.12] text-xs font-semibold text-[#F1F3F5] inline-flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Mic className="w-4 h-4 text-amber-400" />
              <span>{samples.length > 0 ? `Thu thêm mẫu #${samples.length + 1}` : "Bắt đầu thu mẫu #1"}</span>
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
                ? recordSeconds < 12
                  ? "Đang thu... Hãy đọc rõ chữ, giữ khoảng cách 15–20cm tới micro"
                  : "Độ dài đoạn này đã rất chuẩn — bạn có thể bấm Dừng"
                : "Đọc tự nhiên từng đoạn bên dưới để AI học đủ thanh điệu của bạn"}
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
              <span>
                {targetEngine === "local"
                  ? "Bộ 5 kịch bản luyện giọng đa ngữ điệu"
                  : "Đoạn văn mẫu gợi ý để đọc khi thu"}
              </span>
            </span>
            {showScript ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>

          {showScript && (
            <div className="mt-2.5 flex flex-col gap-2">
              {targetEngine === "local" && (
                <div className="flex flex-wrap gap-1.5">
                  {LOCAL_TRAINING_PROMPTS.map((item, idx) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setSelectedPromptIdx(idx);
                        if (samples.length === 0) {
                          setRefText(item.text);
                        }
                      }}
                      className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                        selectedPromptIdx === idx
                          ? "bg-amber-500/20 border border-amber-500/50 text-amber-300"
                          : "bg-[#12151C] border border-white/[0.08] text-[#949CA9] hover:text-[#F1F3F5]"
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              )}
              <p className="text-xs text-[#B8C0CC] leading-relaxed whitespace-pre-line bg-[#12151C] border border-white/[0.06] rounded-lg p-3">
                {activeReadingPrompt}
              </p>
            </div>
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
          multiple
          onChange={handleFileInput}
          className="hidden"
        />
        <div className="flex flex-col items-center gap-2">
          <Upload className="w-4 h-4 text-amber-400" />
          <p className="text-xs font-medium text-[#D4D8E0]">
            Cách 2: Kéo thả hoặc chọn nhiều file ghi âm sạch (.wav, .mp3, .m4a)
          </p>
          <p className="text-[11px] text-[#788191] font-mono tabular-nums">
            Hỗ trợ tối đa {maxAllowedFiles} tệp (≤ 10MB/tệp) · Nên chọn bản thu điện thoại/mic rời rõ tiếng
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

      {/* Ready Samples List + Coverage Indicator */}
      {samples.length > 0 && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between text-xs text-[#949CA9]">
            <span className="font-medium text-[#D4D8E0]">Mẫu giọng huấn luyện đã sẵn sàng</span>
            <span className="font-mono tabular-nums">
              {samples.length}/{maxAllowedFiles} tệp
              {totalKnownDurationSec > 0 ? ` · ~${formatDuration(totalKnownDurationSec)}` : ""}
            </span>
          </div>

          {targetEngine === "local" && trainingCoverage && (
            <div
              className={`rounded-lg px-3 py-2 border text-[11px] leading-relaxed ${
                trainingCoverage.tier === "optimal"
                  ? "bg-emerald-950/30 border-emerald-500/30 text-emerald-200"
                  : trainingCoverage.tier === "good"
                    ? "bg-amber-950/25 border-amber-500/30 text-amber-200"
                    : "bg-white/[0.03] border-white/[0.1] text-[#C8CDD6]"
              }`}
            >
              <p className="font-semibold">{trainingCoverage.label}</p>
              <p className="opacity-85 mt-0.5">{trainingCoverage.hint}</p>
            </div>
          )}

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
            Lời thoại của mẫu #1 (chỉ cần nếu dùng F5-TTS, có thể để trống với XTTS-v2)
          </label>
          <textarea
            id="clone-ref-text"
            value={refText}
            onChange={(e) => setRefText(e.target.value)}
            rows={2}
            placeholder="Nhập đúng nội dung bạn vừa đọc trong file mẫu #1..."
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
            <span className="truncate">{cloningPhase || "Đang xử lý..."}</span>
          </>
        ) : (
          <>
            <Sparkles className="w-4 h-4" />
            <span>
              {targetEngine === "local"
                ? isLocalServerConnected
                  ? `Huấn luyện & Lưu giọng Offline (${samples.length} mẫu)`
                  : `Lưu ${samples.length || 0} mẫu giọng Offline (Local)`
                : "Nhân bản giọng & Lưu hồ sơ"}
            </span>
          </>
        )}
      </button>

      {/* Honest Deep Fine-Tuning Guide Accordion for Local Mode */}
      {targetEngine === "local" && (
        <div className="rounded-lg bg-[#0B0D11] border border-white/[0.08] p-3 flex flex-col gap-2">
          <button
            type="button"
            onClick={() => setShowDeepTrainInfo((prev) => !prev)}
            className="w-full flex items-center justify-between text-xs text-[#C8CDD6] hover:text-amber-400 transition-colors cursor-pointer"
          >
            <span className="inline-flex items-center gap-1.5 font-medium">
              <GraduationCap className="w-3.5 h-3.5 text-amber-400" />
              <span>Muốn giống 90–98%? Hướng dẫn Fine-tune chuyên sâu</span>
            </span>
            {showDeepTrainInfo ? (
              <ChevronUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </button>

          {showDeepTrainInfo && (
            <div className="text-[11px] text-[#949CA9] leading-relaxed space-y-1.5 pt-1 border-t border-white/[0.06]">
              <p>
                • <strong className="text-[#D4D8E0]">Huấn luyện đa mẫu ngay tại đây (CPU chạy được):</strong>{" "}
                Thu 3–8 đoạn sạch (chế độ Micro Studio + máy chủ v1.5 lọc ồn &amp; trích xuất đặc trưng `.pt`) giúp tăng độ giống lên mức khá tốt (~70–85%).
              </p>
              <p>
                • <strong className="text-[#D4D8E0]">Fine-tune trọng số mô hình (90–98% giống thật):</strong>{" "}
                Cần 15–30 phút giọng thu sạch và card đồ họa NVIDIA ≥ 12GB VRAM (có thể chạy miễn phí trên Google Colab T4 GPU với bộ mã <span className="font-mono text-[#D4D8E0]">viXTTS Fine-tuning</span>), sau đó chép file <span className="font-mono text-[#D4D8E0]">model.pth</span> đã huấn luyện đè vào thư mục <span className="font-mono text-[#D4D8E0]">models_cache/viXTTS</span>.
              </p>
              <p>
                • <strong className="text-[#D4D8E0]">Không muốn tự train GPU:</strong> Dùng <span className="text-[#D4D8E0]">ElevenLabs Professional Voice Cloning (PVC)</span> trên gói Creator+ với 30 phút ghi âm rồi đồng bộ Voice ID vào ứng dụng này.
              </p>
            </div>
          )}
        </div>
      )}

      <p className="text-[11px] text-[#788191] leading-relaxed">
        {targetEngine === "local"
          ? "Toàn bộ mẫu giọng lưu cục bộ trong trình duyệt (IndexedDB) và hồ sơ đã huấn luyện (.pt) lưu ngay trên máy tính của bạn trong thư mục trained_voices — không gửi lên máy chủ ngoài."
          : "Instant Voice Cloning trên ElevenLabs yêu cầu gói Starter trở lên. Giọng tạo xong sẽ tự động lưu vào trình duyệt."}
      </p>
    </form>
  );
}
