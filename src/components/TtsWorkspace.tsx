import { useEffect, useMemo, useRef, useState } from "react";
import {
  Cpu,
  Download,
  Loader2,
  Play,
  RotateCcw,
  Sliders,
  Sparkles,
  Square,
  Stethoscope,
  Undo2,
  Volume2,
  Wand2,
} from "lucide-react";
import {
  LocalServerConfig,
  LocalServerConnection,
  RecordingItem,
  TabId,
  VoiceProfile,
  VoiceSettings,
} from "../types";
import {
  DEFAULT_VOICE_SETTINGS,
  buildDownloadFilename,
  countWords,
  estimateReadingSeconds,
  formatDuration,
  formatTimestamp,
  normalizeLocalServerUrl,
} from "../lib/storage";
import { getLocalAudioSamples } from "../lib/localAudioDb";
import {
  DiagnosticQuickAction,
  DiagnosticReport,
  LocalJobStatus,
  SystemCheckItem,
  classifyBackendApiError,
  classifyLocalTtsError,
  pollLocalServerStatus,
  probeLocalServerHealth,
  runSystemSelfCheck,
} from "../lib/diagnostics";
import { LOCAL_VOICE_SERVER_PY, downloadTextFile } from "../lib/localServerTemplate";
import { AudioPlayer } from "./AudioPlayer";
import { DiagnosticErrorCard, SystemSelfCheckPanel } from "./DiagnosticPanel";

interface TtsWorkspaceProps {
  profiles: VoiceProfile[];
  selectedProfileId: string;
  onSelectProfile: (id: string) => void;
  apiKey: string;
  localConfig: LocalServerConfig;
  localConnection: LocalServerConnection;
  recordings: RecordingItem[];
  activeRecordingId: string | null;
  onSelectRecording: (id: string) => void;
  onAddRecording: (item: RecordingItem) => void;
  onNavigateTab: (tab: TabId) => void;
}

const SAMPLE_VIETNAMESE_SCRIPT =
  "Chào mừng bạn quay trở lại với bản tin công nghệ buổi sáng nay. Trong 5 phút tới, chúng ta sẽ cùng điểm qua 3 xu hướng AI nổi bật nhất giúp tiết kiệm 50% thời gian làm việc mỗi ngày, đặc biệt là ứng dụng giọng nói tự nhiên cho video và podcast cá nhân.";

const LOCAL_TIMEOUT_MS = 150_000;
const LOCAL_SLOW_WARNING_SEC = 35;

export function TtsWorkspace({
  profiles,
  selectedProfileId,
  onSelectProfile,
  apiKey,
  localConfig,
  localConnection,
  recordings,
  activeRecordingId,
  onSelectRecording,
  onAddRecording,
  onNavigateTab,
}: TtsWorkspaceProps) {
  const [text, setText] = useState("");
  const [previousRawText, setPreviousRawText] = useState<string | null>(null);
  const [settings, setSettings] = useState<VoiceSettings>(DEFAULT_VOICE_SETTINGS);

  const [isOptimizing, setIsOptimizing] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [liveLocalStatus, setLiveLocalStatus] = useState<LocalJobStatus | null>(null);
  const [autoPlayKey, setAutoPlayKey] = useState("");

  const [successNotice, setSuccessNotice] = useState<string | null>(null);
  const [diagnosticReport, setDiagnosticReport] = useState<DiagnosticReport | null>(null);
  const [lastFailedOp, setLastFailedOp] = useState<"optimize" | "generate" | null>(null);

  const [showSelfCheck, setShowSelfCheck] = useState(false);
  const [isCheckingSystem, setIsCheckingSystem] = useState(false);
  const [selfCheckItems, setSelfCheckItems] = useState<SystemCheckItem[]>([]);

  const abortControllerRef = useRef<AbortController | null>(null);
  const abortReasonRef = useRef<"user" | "timeout" | null>(null);
  const liveLocalStatusRef = useRef<LocalJobStatus | null>(null);
  const elapsedSecRef = useRef(0);

  const selectedProfile = useMemo(
    () => profiles.find((p) => p.id === selectedProfileId) || profiles[0] || null,
    [profiles, selectedProfileId]
  );

  const isLocalProfile = selectedProfile?.engine === "local";
  const isGeminiProfile = selectedProfile?.engine === "gemini";

  const activeRecording = useMemo(
    () => recordings.find((r) => r.id === activeRecordingId) || recordings[0] || null,
    [recordings, activeRecordingId]
  );

  const charCount = text.length;
  const wordCount = useMemo(() => countWords(text), [text]);
  const estimatedSeconds = useMemo(
    () => estimateReadingSeconds(text, settings.speed),
    [text, settings.speed]
  );

  // Clean up pending request on unmount
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  // Track elapsed time while generating
  useEffect(() => {
    if (!isGenerating) {
      setElapsedSec(0);
      elapsedSecRef.current = 0;
      setLiveLocalStatus(null);
      liveLocalStatusRef.current = null;
      return;
    }

    const started = Date.now();
    const timer = window.setInterval(() => {
      const sec = Math.floor((Date.now() - started) / 1000);
      elapsedSecRef.current = sec;
      setElapsedSec(sec);
    }, 500);

    return () => window.clearInterval(timer);
  }, [isGenerating]);

  // Poll Local AI server GET /status every 1.5s while generating offline audio
  useEffect(() => {
    if (!isGenerating || !isLocalProfile) return;
    let active = true;

    const poll = async () => {
      const status = await pollLocalServerStatus(localConfig.url);
      if (active && status) {
        liveLocalStatusRef.current = status;
        setLiveLocalStatus(status);
      }
    };

    const initialTimer = window.setTimeout(poll, 700);
    const interval = window.setInterval(poll, 1500);
    return () => {
      active = false;
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
    };
  }, [isGenerating, isLocalProfile, localConfig.url]);

  const handleRunSelfCheck = async () => {
    setShowSelfCheck(true);
    setIsCheckingSystem(true);
    try {
      const results = await runSystemSelfCheck({
        localUrl: localConfig.url,
        selectedProfile,
        apiKey,
        text,
      });
      setSelfCheckItems(results);
    } finally {
      setIsCheckingSystem(false);
    }
  };

  const handleCancelGeneration = () => {
    if (abortControllerRef.current) {
      abortReasonRef.current = "user";
      abortControllerRef.current.abort();
    }
  };

  const handleOptimizeWithGemini = async () => {
    const trimmed = text.trim();
    if (!trimmed) {
      setDiagnosticReport({
        severity: "warning",
        code: "EMPTY_SCRIPT",
        title: "Chưa có nội dung để tối ưu",
        cause: "Ô kịch bản hiện đang trống.",
        suggestions: ["Nhập kịch bản tiếng Việt của bạn hoặc bấm 'Điền đoạn mẫu' ở góc trên phải rồi thử lại."],
        quickActions: [],
      });
      return;
    }

    setIsOptimizing(true);
    setSuccessNotice(null);
    setDiagnosticReport(null);
    setLastFailedOp(null);

    try {
      const response = await fetch("/api/optimize-speech", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: trimmed,
          styleNote: selectedProfile?.styleNote || "",
        }),
      });

      const rawBody = await response.text();
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = JSON.parse(rawBody) as Record<string, unknown>;
      } catch {
        parsed = null;
      }

      if (!response.ok || !parsed) {
        setLastFailedOp("optimize");
        setDiagnosticReport(
          classifyBackendApiError({
            feature: "gemini_optimize",
            response,
            rawBody,
            parsedJson: parsed,
          })
        );
        return;
      }

      if (typeof parsed.optimizedText === "string" && parsed.optimizedText.trim()) {
        setPreviousRawText(text);
        setText(parsed.optimizedText.trim());
        setSuccessNotice("Đã tối ưu câu chữ và nhịp ngắt nghỉ tự nhiên bằng Gemini.");
      } else {
        setLastFailedOp("optimize");
        setDiagnosticReport(
          classifyBackendApiError({
            feature: "gemini_optimize",
            response,
            rawBody,
            parsedJson: parsed,
          })
        );
      }
    } catch (err: unknown) {
      setLastFailedOp("optimize");
      setDiagnosticReport(
        classifyBackendApiError({
          feature: "gemini_optimize",
          thrownError: err,
        })
      );
    } finally {
      setIsOptimizing(false);
    }
  };

  const handleUndoOptimization = () => {
    if (previousRawText !== null) {
      setText(previousRawText);
      setPreviousRawText(null);
      setSuccessNotice(null);
    }
  };

  const handleGenerateLocalAudio = async (trimmed: string, profile: VoiceProfile) => {
    const baseUrl = normalizeLocalServerUrl(localConfig.url);
    if (!baseUrl) {
      setLastFailedOp("generate");
      setDiagnosticReport({
        severity: "error",
        code: "INVALID_LOCAL_URL",
        title: "Địa chỉ máy chủ Local chưa hợp lệ",
        cause: "URL máy chủ AI Local phải bắt đầu bằng http:// hoặc https:// (ví dụ: http://127.0.0.1:8765).",
        suggestions: ["Vào tab Cài Đặt API → Local AI để khôi phục địa chỉ mặc định http://127.0.0.1:8765."],
        quickActions: [
          { kind: "navigate_settings", label: "Mở cài đặt Local AI", primary: true, targetTab: "settings" },
        ],
      });
      return;
    }

    const sampleKey = profile.localSampleKey || profile.voiceId;
    const storedSamples = await getLocalAudioSamples(sampleKey);
    if (storedSamples.length === 0) {
      setLastFailedOp("generate");
      setDiagnosticReport({
        severity: "error",
        code: "LOCAL_SAMPLE_MISSING",
        title: "Không tìm thấy tệp mẫu giọng của hồ sơ này",
        cause: `Hồ sơ "${profile.name}" chưa có tệp âm thanh mẫu hợp lệ trong bộ nhớ trình duyệt (IndexedDB).`,
        suggestions: [
          "Vào tab Quản Lý Hồ Sơ Giọng và thu âm hoặc tải lên lại 3–5 mẫu giọng rõ tiếng (15–25 giây/mẫu).",
          "Không dùng chế độ ẩn danh (Incognito) nếu muốn lưu lâu dài tệp mẫu giọng Offline.",
        ],
        quickActions: [
          { kind: "navigate_profiles", label: "Tạo lại mẫu giọng", primary: true, targetTab: "profiles" },
        ],
      });
      return;
    }

    setIsGenerating(true);
    setSuccessNotice(null);
    setDiagnosticReport(null);
    setLastFailedOp(null);

    const controller = new AbortController();
    abortControllerRef.current = controller;
    abortReasonRef.current = null;
    const timeoutId = window.setTimeout(() => {
      abortReasonRef.current = "timeout";
      controller.abort();
    }, LOCAL_TIMEOUT_MS);

    try {
      const formData = new FormData();
      formData.append("text", trimmed);
      formData.append("model", localConfig.model);
      formData.append("language", "vi");
      formData.append("speed", String(settings.speed));
      formData.append("trained_voice_id", sampleKey);
      if (profile.refText) {
        formData.append("ref_text", profile.refText);
      }
      for (const sampleEntry of storedSamples) {
        formData.append(
          "speaker_wav",
          sampleEntry.blob,
          sampleEntry.fileName || "speaker.webm"
        );
      }

      const response = await fetch(`${baseUrl}/tts`, {
        method: "POST",
        body: formData,
        signal: controller.signal,
      });

      window.clearTimeout(timeoutId);

      if (!response.ok) {
        let detail = "";
        try {
          const errJson = await response.json();
          if (typeof errJson?.detail === "string") detail = errJson.detail;
        } catch {
          try {
            detail = (await response.text()).slice(0, 300);
          } catch {
            // Ignore
          }
        }
        const health = await probeLocalServerHealth(baseUrl, 3000);
        setLastFailedOp("generate");
        setDiagnosticReport(
          classifyLocalTtsError({
            reason: "http_error",
            detail,
            httpStatus: response.status,
            elapsedSec: elapsedSecRef.current,
            text: trimmed,
            health,
            lastJobStatus: liveLocalStatusRef.current,
          })
        );
        return;
      }

      const audioBlob = await response.blob();
      if (!audioBlob || audioBlob.size < 100) {
        const health = await probeLocalServerHealth(baseUrl, 3000);
        setLastFailedOp("generate");
        setDiagnosticReport(
          classifyLocalTtsError({
            reason: "empty_audio",
            elapsedSec: elapsedSecRef.current,
            text: trimmed,
            health,
            lastJobStatus: liveLocalStatusRef.current,
          })
        );
        return;
      }

      const audioUrl = URL.createObjectURL(audioBlob);
      const id = `rec-local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

      const newRecording: RecordingItem = {
        id,
        audioUrl,
        text: trimmed,
        voiceName: profile.name,
        voiceId: profile.voiceId,
        createdAt: Date.now(),
        settings: { ...settings },
        charCount: trimmed.length,
        format: "wav",
        engine: "local",
      };

      onAddRecording(newRecording);
      setAutoPlayKey(id);
      setSuccessNotice(
        `Đã tạo âm thanh offline bằng ${localConfig.model === "f5_tts" ? "F5-TTS" : "XTTS-v2"} trong ${Math.max(1, elapsedSecRef.current)} giây.`
      );
    } catch (err: unknown) {
      window.clearTimeout(timeoutId);
      const isAbort = (err as Error)?.name === "AbortError";
      const health = await probeLocalServerHealth(baseUrl, 3000);
      setLastFailedOp("generate");
      setDiagnosticReport(
        classifyLocalTtsError({
          reason: isAbort
            ? abortReasonRef.current === "timeout"
              ? "timeout"
              : "aborted"
            : "network_error",
          detail: err instanceof Error ? err.message : "",
          elapsedSec: elapsedSecRef.current,
          text: trimmed,
          health,
          lastJobStatus: liveLocalStatusRef.current,
        })
      );
    } finally {
      window.clearTimeout(timeoutId);
      abortControllerRef.current = null;
      abortReasonRef.current = null;
      setIsGenerating(false);
    }
  };

  const handleGenerateGeminiAudio = async (trimmed: string, profile: VoiceProfile) => {
    setIsGenerating(true);
    setSuccessNotice(null);
    setDiagnosticReport(null);
    setLastFailedOp(null);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const response = await fetch("/api/gemini/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: trimmed,
          voiceName: profile.voiceId || "Kore",
          styleNote: profile.styleNote || "",
          speed: settings.speed,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const rawBody = await response.text();
        let parsed: Record<string, unknown> | null = null;
        try {
          parsed = JSON.parse(rawBody) as Record<string, unknown>;
        } catch {
          parsed = null;
        }
        setLastFailedOp("generate");
        setDiagnosticReport(
          classifyBackendApiError({
            feature: "gemini_tts",
            response,
            rawBody,
            parsedJson: parsed,
          })
        );
        return;
      }

      const audioBlob = await response.blob();
      const audioUrl = URL.createObjectURL(audioBlob);
      const id = `rec-gemini-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

      const newRecording: RecordingItem = {
        id,
        audioUrl,
        text: trimmed,
        voiceName: profile.name,
        voiceId: profile.voiceId,
        createdAt: Date.now(),
        settings: { ...settings },
        charCount: trimmed.length,
        format: "wav",
        engine: "gemini",
      };

      onAddRecording(newRecording);
      setAutoPlayKey(id);
      setSuccessNotice(
        "Đã tạo âm thanh thành công bằng Gemini TTS tích hợp sẵn. Bạn có thể nghe thử hoặc tải xuống (.wav)."
      );
    } catch (err: unknown) {
      if ((err as Error)?.name !== "AbortError") {
        setLastFailedOp("generate");
        setDiagnosticReport(
          classifyBackendApiError({
            feature: "gemini_tts",
            thrownError: err,
          })
        );
      }
    } finally {
      abortControllerRef.current = null;
      setIsGenerating(false);
    }
  };

  const handleGenerateAudio = async () => {
    const trimmed = text.trim();
    if (!trimmed) {
      setDiagnosticReport({
        severity: "warning",
        code: "EMPTY_SCRIPT",
        title: "Chưa nhập văn bản cần đọc",
        cause: "Ô kịch bản đang trống.",
        suggestions: ["Nhập văn bản tiếng Việt hoặc bấm 'Điền đoạn mẫu' rồi nhấn Tạo Âm Thanh."],
        quickActions: [],
      });
      return;
    }

    if (!selectedProfile) {
      setDiagnosticReport({
        severity: "error",
        code: "NO_PROFILE",
        title: "Chưa có hồ sơ giọng đọc nào",
        cause: "Bạn chưa chọn hoặc chưa tạo hồ sơ giọng nói.",
        suggestions: ["Mở tab Quản Lý Hồ Sơ Giọng để chọn hoặc thu âm giọng mới."],
        quickActions: [
          { kind: "navigate_profiles", label: "Mở Quản Lý Hồ Sơ Giọng", primary: true, targetTab: "profiles" },
        ],
      });
      return;
    }

    if (selectedProfile.engine === "gemini") {
      await handleGenerateGeminiAudio(trimmed, selectedProfile);
      return;
    }

    if (selectedProfile.engine === "local") {
      await handleGenerateLocalAudio(trimmed, selectedProfile);
      return;
    }

    if (!apiKey.trim()) {
      setLastFailedOp("generate");
      setDiagnosticReport({
        severity: "error",
        code: "MISSING_API_KEY",
        title: "Chưa cấu hình ElevenLabs API Key",
        cause: `Hồ sơ "${selectedProfile.name}" sử dụng ElevenLabs Cloud nhưng bạn chưa lưu API Key.`,
        suggestions: [
          "Nhập ElevenLabs API Key trong tab Cài Đặt API → ElevenLabs API.",
          "Hoặc chuyển sang hồ sơ giọng [Offline] Local AI / [Gemini] tích hợp sẵn để không cần ElevenLabs Key.",
        ],
        quickActions: [
          { kind: "navigate_settings", label: "Mở Cài Đặt API", primary: true, targetTab: "settings" },
          { kind: "switch_gemini_voice", label: "Chuyển sang giọng Gemini" },
        ],
      });
      return;
    }

    setIsGenerating(true);
    setSuccessNotice(null);
    setDiagnosticReport(null);
    setLastFailedOp(null);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const response = await fetch("/api/elevenlabs/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          apiKey: apiKey.trim(),
          voiceId: selectedProfile.voiceId,
          text: trimmed,
          stability: settings.stability,
          similarityBoost: settings.similarityBoost,
          speed: settings.speed,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const rawBody = await response.text();
        let parsed: Record<string, unknown> | null = null;
        try {
          parsed = JSON.parse(rawBody) as Record<string, unknown>;
        } catch {
          parsed = null;
        }
        setLastFailedOp("generate");
        setDiagnosticReport(
          classifyBackendApiError({
            feature: "elevenlabs_tts",
            response,
            rawBody,
            parsedJson: parsed,
          })
        );
        return;
      }

      const audioBlob = await response.blob();
      const audioUrl = URL.createObjectURL(audioBlob);
      const id = `rec-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      const newRecording: RecordingItem = {
        id,
        audioUrl,
        text: trimmed,
        voiceName: selectedProfile.name,
        voiceId: selectedProfile.voiceId,
        createdAt: Date.now(),
        settings: { ...settings },
        charCount: trimmed.length,
        format: "mp3",
        engine: "elevenlabs",
      };

      onAddRecording(newRecording);
      setAutoPlayKey(id);
      setSuccessNotice(
        "Đã tạo file âm thanh thành công. Bạn có thể nghe thử hoặc tải xuống định dạng MP3."
      );
    } catch (err: unknown) {
      if ((err as Error)?.name !== "AbortError") {
        setLastFailedOp("generate");
        setDiagnosticReport(
          classifyBackendApiError({
            feature: "elevenlabs_tts",
            thrownError: err,
          })
        );
      }
    } finally {
      abortControllerRef.current = null;
      setIsGenerating(false);
    }
  };

  const handleQuickAction = (action: DiagnosticQuickAction) => {
    switch (action.kind) {
      case "navigate_settings":
        onNavigateTab("settings");
        break;
      case "navigate_profiles":
        onNavigateTab("profiles");
        break;
      case "download_local_server":
        downloadTextFile("local_voice_server_v1_5.py", LOCAL_VOICE_SERVER_PY);
        setSuccessNotice(
          "Đã tải xuống local_voice_server_v1_5.py. Hãy chép vào thư mục máy chủ, tắt cmd cũ và chạy: python local_voice_server_v1_5.py."
        );
        break;
      case "switch_gemini_voice": {
        const geminiVoice = profiles.find((p) => p.engine === "gemini");
        if (geminiVoice) {
          onSelectProfile(geminiVoice.id);
          setDiagnosticReport(null);
          setSuccessNotice(`Đã chuyển sang giọng "${geminiVoice.name}" (Gemini TTS). Nhấn Tạo Âm Thanh để thử ngay.`);
        } else {
          onNavigateTab("profiles");
        }
        break;
      }
      case "add_punctuation": {
        const trimmed = text.trim();
        if (trimmed && !/[.!?…]$/.test(trimmed)) {
          const isQuestion = /(không|chưa|sao|thế nào|gì|đâu|ai|bao nhiêu|mấy|à|nhỉ|chăng)$/i.test(trimmed);
          setText(`${trimmed}${isQuestion ? "?" : "."}`);
          setDiagnosticReport(null);
          setSuccessNotice("Đã tự động thêm dấu kết thúc câu để viXTTS ngắt giọng chính xác.");
        }
        break;
      }
      case "shorten_script": {
        const trimmed = text.trim();
        const firstSentence = trimmed.split(/(?<=[.!?…])\s+/)[0] || trimmed.slice(0, 120);
        const cleaned = firstSentence.slice(0, 130).trim();
        const withPunct = /[.!?…]$/.test(cleaned) ? cleaned : `${cleaned}.`;
        setPreviousRawText(text);
        setText(withPunct);
        setDiagnosticReport(null);
        setSuccessNotice("Đã cắt tạm 1 câu ngắn để kiểm tra tốc độ trên CPU (bạn có thể bấm 'Hoàn tác bản gốc' bất cứ lúc nào).");
        break;
      }
      case "run_self_check":
        void handleRunSelfCheck();
        break;
      case "retry":
        if (lastFailedOp === "optimize") {
          void handleOptimizeWithGemini();
        } else {
          void handleGenerateAudio();
        }
        break;
    }
  };

  const handleResetSettings = () => {
    setSettings(DEFAULT_VOICE_SETTINGS);
  };

  const handleDownloadHistoryItem = (item: RecordingItem) => {
    const link = document.createElement("a");
    link.href = item.audioUrl;
    link.download = buildDownloadFilename(item.voiceName, item.createdAt, item.format || "mp3");
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const tokenProgressPercent =
    liveLocalStatus &&
    liveLocalStatus.maxTokens &&
    liveLocalStatus.maxTokens > 0 &&
    typeof liveLocalStatus.tokensGenerated === "number"
      ? Math.min(100, Math.round((liveLocalStatus.tokensGenerated / liveLocalStatus.maxTokens) * 100))
      : null;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-8 items-start">
      {/* Left column: Script Editor + Diagnostics + Audio Result & Session History */}
      <div className="flex flex-col gap-6 min-w-0">
        <section className="flex flex-col gap-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-[#F1F3F5]">
                Kịch bản đọc
              </h1>
              <p className="text-sm text-[#949CA9] mt-0.5">
                Nhập văn bản tiếng Việt và tinh chỉnh nhịp nói trước khi tổng hợp giọng đọc.
              </p>
            </div>

            <div className="flex items-center gap-3 text-xs">
              <button
                type="button"
                onClick={() => void handleRunSelfCheck()}
                disabled={isCheckingSystem}
                className="inline-flex items-center gap-1.5 text-[#C8CDD6] hover:text-amber-400 transition-colors font-medium whitespace-nowrap cursor-pointer"
              >
                <Stethoscope className="w-3.5 h-3.5 text-amber-400" />
                <span>{isCheckingSystem ? "Đang kiểm tra..." : "Kiểm tra lỗi"}</span>
              </button>

              {!text.trim() && (
                <button
                  type="button"
                  onClick={() => {
                    setText(SAMPLE_VIETNAMESE_SCRIPT);
                    setPreviousRawText(null);
                    setSuccessNotice(null);
                    setDiagnosticReport(null);
                  }}
                  className="text-amber-400 hover:text-amber-300 transition-colors font-medium whitespace-nowrap cursor-pointer"
                >
                  Điền đoạn mẫu
                </button>
              )}
              {previousRawText !== null && (
                <button
                  type="button"
                  onClick={handleUndoOptimization}
                  className="inline-flex items-center gap-1.5 text-[#949CA9] hover:text-[#F1F3F5] transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                  <span>Hoàn tác bản gốc</span>
                </button>
              )}
              {text.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setText("");
                    setPreviousRawText(null);
                    setSuccessNotice(null);
                    setDiagnosticReport(null);
                  }}
                  className="text-[#949CA9] hover:text-[#F1F3F5] transition-colors whitespace-nowrap cursor-pointer"
                >
                  Xóa trắng
                </button>
              )}
            </div>
          </div>

          <div className="bg-[#12151C] border border-white/[0.08] focus-within:border-amber-500/50 rounded-xl transition-colors">
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Nhập hoặc dán kịch bản tiếng Việt của bạn vào đây... Ví dụ: lời dẫn video YouTube, bản tin podcast, thuyết minh khóa học hoặc quảng cáo."
              rows={9}
              className="w-full min-h-[220px] sm:min-h-[260px] bg-transparent px-5 pt-5 pb-3 text-[15px] leading-relaxed text-[#F1F3F5] placeholder:text-[#5B6373] resize-y focus:outline-none"
            />

            {/* Unboxed metadata footer strip */}
            <div className="px-5 py-3 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#949CA9] font-mono tabular-nums">
                <span>{charCount.toLocaleString("vi-VN")} ký tự</span>
                <span aria-hidden="true">·</span>
                <span>{wordCount.toLocaleString("vi-VN")} từ</span>
                <span aria-hidden="true">·</span>
                <span>Ước tính đọc ~{formatDuration(estimatedSeconds)}</span>
              </div>

              <button
                type="button"
                onClick={handleOptimizeWithGemini}
                disabled={isOptimizing || isGenerating || !text.trim()}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-[#F1F3F5] bg-white/[0.06] hover:bg-white/[0.11] disabled:opacity-45 disabled:pointer-events-none border border-white/[0.1] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-amber-500"
              >
                {isOptimizing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
                ) : (
                  <Wand2 className="w-3.5 h-3.5 text-amber-400" />
                )}
                <span>{isOptimizing ? "Đang tối ưu bằng Gemini..." : "Tối ưu văn nói bằng Gemini"}</span>
              </button>
            </div>
          </div>

          {/* Live Progress & Stall Warning while Generating */}
          {isGenerating && (
            <div className="rounded-xl bg-[#12151C] border border-amber-500/30 p-4 flex flex-col gap-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Loader2 className="w-4 h-4 animate-spin text-amber-400 shrink-0" />
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[#F1F3F5] truncate">
                      {isLocalProfile
                        ? liveLocalStatus?.message || "Đang gửi yêu cầu tới máy chủ Local AI..."
                        : isGeminiProfile
                          ? "Đang tổng hợp giọng nói bằng Gemini TTS..."
                          : "Đang tổng hợp giọng nói từ ElevenLabs..."}
                    </p>
                    <p className="text-[11px] font-mono tabular-nums text-[#949CA9] mt-0.5">
                      Thời gian đã chạy: {formatDuration(elapsedSec)}
                      {isLocalProfile && localConnection.device ? ` · Thiết bị: ${localConnection.device}` : ""}
                      {liveLocalStatus?.chunkTotal && liveLocalStatus.chunkTotal > 1
                        ? ` · Đoạn ${liveLocalStatus.chunkIndex}/${liveLocalStatus.chunkTotal}`
                        : ""}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleCancelGeneration}
                  className="h-8 px-3 rounded-lg bg-white/[0.07] hover:bg-red-950/60 border border-white/[0.1] hover:border-red-500/40 text-xs font-semibold text-[#F1F3F5] hover:text-red-200 inline-flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer"
                >
                  <Square className="w-3 h-3 fill-current" />
                  <span>Hủy</span>
                </button>
              </div>

              {tokenProgressPercent !== null && (
                <div className="w-full h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
                  <div
                    className="h-full bg-amber-500 transition-all duration-300"
                    style={{ width: `${Math.max(4, tokenProgressPercent)}%` }}
                  />
                </div>
              )}

              {isLocalProfile && elapsedSec >= LOCAL_SLOW_WARNING_SEC && (
                <div className="rounded-lg bg-amber-950/30 border border-amber-500/25 px-3 py-2 text-xs text-amber-200/95 leading-relaxed">
                  <span className="font-semibold">Phát hiện xử lý lâu ({elapsedSec}s): </span>
                  {liveLocalStatus
                    ? `Máy Local vẫn đang chạy trên ${localConnection.device || "CPU"} (${liveLocalStatus.message}). Nếu thấy quá chậm, bạn có thể bấm Hủy và thử đoạn ngắn hơn.`
                    : "Máy chủ Local chưa phản hồi tiến độ (/status) — rất có thể bạn đang chạy bản cũ hơn v1.5 hoặc mô hình bị kẹt trên CPU. Hãy bấm Hủy rồi tải local_voice_server_v1_5.py."}
                </div>
              )}
            </div>
          )}

          {/* On-demand System Self-Check Panel */}
          {showSelfCheck && (
            <SystemSelfCheckPanel
              items={selfCheckItems}
              isRunning={isCheckingSystem}
              onRerun={() => void handleRunSelfCheck()}
              onQuickAction={handleQuickAction}
              onClose={() => setShowSelfCheck(false)}
            />
          )}

          {/* Structured Error Diagnosis & Repair Proposal Card */}
          {diagnosticReport && (
            <DiagnosticErrorCard
              report={diagnosticReport}
              onQuickAction={handleQuickAction}
              onDismiss={() => setDiagnosticReport(null)}
            />
          )}

          {/* Success Notice */}
          {successNotice && !diagnosticReport && (
            <div
              role="status"
              className="flex items-start gap-2.5 px-4 py-3 rounded-xl border bg-emerald-950/30 border-emerald-500/25 text-emerald-200 text-sm"
            >
              <Sparkles className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <span className="leading-snug">{successNotice}</span>
            </div>
          )}
        </section>

        {/* Result Area: Active Audio Player + Recent 5 Session Recordings */}
        <section className="flex flex-col gap-4 pt-2">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-base font-semibold text-[#F1F3F5]">Bản thu âm thanh</h2>
            <span className="text-xs text-[#949CA9] font-mono tabular-nums">
              {recordings.length}/5 bản thu gần nhất trong phiên
            </span>
          </div>

          {activeRecording ? (
            <AudioPlayer recording={activeRecording} autoPlayKey={autoPlayKey} />
          ) : (
            <div className="bg-[#12151C] border border-dashed border-white/[0.1] rounded-xl px-6 py-10 text-center">
              <Volume2 className="w-6 h-6 text-[#5B6373] mx-auto mb-3" />
              <p className="text-sm font-medium text-[#C8CDD6]">Chưa có bản thu nào trong phiên này</p>
              <p className="text-xs text-[#788191] mt-1 max-w-md mx-auto">
                Chọn hồ sơ giọng đọc (Local AI Offline, Gemini hoặc ElevenLabs), điều chỉnh thông số bên phải rồi nhấn “Tạo Âm Thanh”.
              </p>
            </div>
          )}

          {recordings.length > 0 && (
            <div className="flex flex-col">
              <div className="pb-2 text-xs font-medium text-[#949CA9]">
                Lịch sử phiên làm việc (tối đa 5 bản thu gần nhất)
              </div>
              <div className="border-t border-white/[0.08] divide-y divide-white/[0.06]">
                {recordings.map((item) => {
                  const isActive = activeRecording?.id === item.id;
                  return (
                    <div
                      key={item.id}
                      className={`flex items-center justify-between gap-4 py-3 px-2 rounded-lg transition-colors ${
                        isActive ? "bg-white/[0.04]" : "hover:bg-white/[0.02]"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSelectRecording(item.id);
                          setAutoPlayKey(`${item.id}-${Date.now()}`);
                        }}
                        className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer"
                      >
                        <span
                          className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 transition-colors ${
                            isActive
                              ? "bg-amber-500 text-[#0B0D11]"
                              : "bg-white/[0.06] text-[#C8CDD6] hover:bg-white/[0.12]"
                          }`}
                        >
                          <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                        </span>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 text-xs">
                            <span className="font-semibold text-[#F1F3F5] truncate">
                              {item.voiceName}
                            </span>
                            <span className="text-[#697282]" aria-hidden="true">
                              ·
                            </span>
                            <span className="font-mono tabular-nums text-[#949CA9] shrink-0">
                              {formatTimestamp(item.createdAt)}
                            </span>
                          </div>
                          <p className="text-xs text-[#858E9E] truncate mt-0.5">
                            {item.text}
                          </p>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDownloadHistoryItem(item)}
                        title={`Tải xuống (.${item.format || "mp3"})`}
                        aria-label={`Tải xuống bản thu ${item.voiceName}`}
                        className="p-2 rounded-lg text-[#949CA9] hover:text-amber-400 hover:bg-white/[0.05] transition-colors shrink-0 cursor-pointer"
                      >
                        <Download className="w-4 h-4" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Right column: Voice Selection & Mastering Sliders */}
      <aside className="bg-[#12151C] border border-white/[0.08] rounded-xl p-5 flex flex-col gap-6 lg:sticky lg:top-20">
        {/* Voice Profile Dropdown */}
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="voice-profile-select" className="text-sm font-semibold text-[#F1F3F5]">
              Hồ sơ giọng nói
            </label>
            <button
              type="button"
              onClick={() => onNavigateTab("profiles")}
              className="text-xs text-amber-400 hover:text-amber-300 transition-colors font-medium whitespace-nowrap cursor-pointer"
            >
              Quản lý ({profiles.length})
            </button>
          </div>

          {profiles.length > 0 ? (
            <>
              <select
                id="voice-profile-select"
                value={selectedProfile?.id || ""}
                onChange={(e) => onSelectProfile(e.target.value)}
                className="w-full h-11 px-3.5 rounded-lg bg-[#0B0D11] border border-white/[0.12] hover:border-white/[0.22] focus:border-amber-500 focus:outline-none text-sm text-[#F1F3F5] cursor-pointer"
              >
                {profiles.map((profile) => (
                  <option key={profile.id} value={profile.id} className="bg-[#12151C] text-[#F1F3F5]">
                    {profile.engine === "local"
                      ? `[Offline] ${profile.name}`
                      : profile.engine === "gemini"
                        ? `[Gemini] ${profile.name}`
                        : profile.name}
                  </option>
                ))}
              </select>

              {selectedProfile && (
                <div className="pt-1 flex flex-col gap-1 text-xs">
                  <div className="flex items-center justify-between text-[#858E9E]">
                    <span>{isLocalProfile || isGeminiProfile ? "Động cơ" : "Voice ID"}</span>
                    <span className="font-mono text-[#C8CDD6] truncate max-w-[210px]">
                      {isLocalProfile
                        ? `Local (${localConfig.model === "f5_tts" ? "F5-TTS" : "XTTS-v2"})`
                        : isGeminiProfile
                          ? `Gemini TTS (${selectedProfile.voiceId})`
                          : selectedProfile.voiceId}
                    </span>
                  </div>
                  {selectedProfile.styleNote && (
                    <p className="text-[#949CA9] leading-relaxed pt-0.5">
                      {selectedProfile.styleNote}
                    </p>
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="p-4 rounded-lg bg-[#0B0D11] border border-white/[0.08] text-xs text-[#949CA9] flex flex-col gap-2">
              <span>Chưa có hồ sơ giọng nói nào được lưu.</span>
              <button
                type="button"
                onClick={() => onNavigateTab("profiles")}
                className="text-amber-400 hover:text-amber-300 font-semibold text-left cursor-pointer"
              >
                Thêm hồ sơ giọng mới →
              </button>
            </div>
          )}
        </div>

        <hr className="border-white/[0.06]" />

        {/* Voice Parameter Sliders */}
        <div className="flex flex-col gap-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#F1F3F5]">
              <Sliders className="w-4 h-4 text-amber-400" />
              <span>Thông số giọng đọc</span>
            </div>
            <button
              type="button"
              onClick={handleResetSettings}
              className="inline-flex items-center gap-1 text-xs text-[#949CA9] hover:text-[#F1F3F5] transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Mặc định</span>
            </button>
          </div>

          {!isLocalProfile && !isGeminiProfile && (
            <>
              {/* Stability */}
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="slider-stability" className="font-medium text-[#D4D8E0]">
                    Độ ổn định (Stability)
                  </label>
                  <span className="font-mono tabular-nums text-amber-400 font-medium">
                    {settings.stability.toFixed(2)}
                  </span>
                </div>
                <input
                  id="slider-stability"
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={settings.stability}
                  onChange={(e) =>
                    setSettings((prev) => ({ ...prev, stability: Number(e.target.value) }))
                  }
                  className="studio-slider"
                />
                <div className="flex justify-between text-[11px] text-[#788191]">
                  <span>Biểu cảm hơn (0.0)</span>
                  <span>Ổn định hơn (1.0)</span>
                </div>
              </div>

              {/* Similarity Boost */}
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="slider-similarity" className="font-medium text-[#D4D8E0]">
                    Độ giống giọng gốc (Similarity)
                  </label>
                  <span className="font-mono tabular-nums text-amber-400 font-medium">
                    {settings.similarityBoost.toFixed(2)}
                  </span>
                </div>
                <input
                  id="slider-similarity"
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={settings.similarityBoost}
                  onChange={(e) =>
                    setSettings((prev) => ({ ...prev, similarityBoost: Number(e.target.value) }))
                  }
                  className="studio-slider"
                />
                <div className="flex justify-between text-[11px] text-[#788191]">
                  <span>Linh hoạt (0.0)</span>
                  <span>Sát giọng gốc (1.0)</span>
                </div>
              </div>
            </>
          )}

          {/* Speed */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="slider-speed" className="font-medium text-[#D4D8E0]">
                Tốc độ đọc (Speed)
              </label>
              <span className="font-mono tabular-nums text-amber-400 font-medium">
                {settings.speed.toFixed(2)}x
              </span>
            </div>
            <input
              id="slider-speed"
              type="range"
              min={0.7}
              max={1.2}
              step={0.01}
              value={settings.speed}
              onChange={(e) =>
                setSettings((prev) => ({ ...prev, speed: Number(e.target.value) }))
              }
              className="studio-slider"
            />
            <div className="flex justify-between text-[11px] text-[#788191]">
              <span>Chậm rãi (0.7x)</span>
              <span>Nhanh hơn (1.2x)</span>
            </div>
          </div>

          {isLocalProfile && (
            <div className="rounded-lg bg-[#0B0D11] border border-white/[0.08] p-3 flex flex-col gap-1.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 font-medium text-[#D4D8E0]">
                  <Cpu className="w-3.5 h-3.5 text-amber-400" />
                  <span>Máy chủ Local GPU</span>
                </span>
                <button
                  type="button"
                  onClick={() => onNavigateTab("settings")}
                  className="text-amber-400 hover:text-amber-300 font-medium cursor-pointer"
                >
                  Cấu hình
                </button>
              </div>
              <p className="text-[11px] text-[#858E9E] leading-relaxed">
                {localConnection.status === "connected"
                  ? `Đã kết nối (${localConnection.device || "Local"}) · Chạy hoàn toàn trên máy tính của bạn.`
                  : "Chưa kết nối máy chủ Local. Mở tab Cài Đặt API để tải và chạy bộ cài offline."}
              </p>
            </div>
          )}
        </div>

        <hr className="border-white/[0.06]" />

        {/* Generate CTA */}
        <div className="flex flex-col gap-3">
          <button
            type="button"
            onClick={handleGenerateAudio}
            disabled={isGenerating || isOptimizing || !text.trim()}
            className="w-full h-12 px-5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-45 disabled:pointer-events-none text-[#0B0D11] font-semibold text-sm inline-flex items-center justify-center gap-2 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
          >
            {isGenerating ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>
                  {isLocalProfile
                    ? `Đang tạo trên máy Local (${formatDuration(elapsedSec)})...`
                    : `Đang tạo âm thanh (${formatDuration(elapsedSec)})...`}
                </span>
              </>
            ) : (
              <>
                <Volume2 className="w-4 h-4" />
                <span>Tạo Âm Thanh</span>
              </>
            )}
          </button>

          <p className="text-[11px] text-[#788191] text-center font-mono">
            {isLocalProfile
              ? `${localConfig.model === "f5_tts" ? "F5-TTS" : "XTTS-v2"} · Offline GPU · WAV`
              : isGeminiProfile
                ? "gemini-3.8-flash-lite-tts · Dùng ngay · WAV"
                : "eleven_multilingual_v2 · MP3"}
          </p>
        </div>
      </aside>
    </div>
  );
}
