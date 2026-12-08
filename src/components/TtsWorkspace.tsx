import { useMemo, useState } from "react";
import {
  AlertCircle,
  Cpu,
  Download,
  Loader2,
  Play,
  RotateCcw,
  Sliders,
  Sparkles,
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
import { getLocalAudioSample } from "../lib/localAudioDb";
import { AudioPlayer } from "./AudioPlayer";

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
  const [autoPlayKey, setAutoPlayKey] = useState("");
  const [statusNotice, setStatusNotice] = useState<{
    type: "error" | "success";
    message: string;
    actionTab?: TabId;
    actionLabel?: string;
  } | null>(null);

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

  const handleOptimizeWithGemini = async () => {
    const trimmed = text.trim();
    if (!trimmed) {
      setStatusNotice({
        type: "error",
        message: "Vui lòng nhập nội dung văn bản trước khi tối ưu bằng Gemini.",
      });
      return;
    }

    setIsOptimizing(true);
    setStatusNotice(null);

    try {
      const response = await fetch("/api/optimize-speech", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: trimmed,
          styleNote: selectedProfile?.styleNote || "",
        }),
      });

      const data = await response.json();
      if (!response.ok) {
        setStatusNotice({
          type: "error",
          message: data?.error || "Không thể tối ưu văn bản bằng Gemini lúc này.",
        });
        return;
      }

      if (typeof data?.optimizedText === "string" && data.optimizedText.trim()) {
        setPreviousRawText(text);
        setText(data.optimizedText.trim());
        setStatusNotice({
          type: "success",
          message: "Đã tối ưu câu chữ và nhịp ngắt nghỉ tự nhiên bằng Gemini.",
        });
      }
    } catch {
      setStatusNotice({
        type: "error",
        message: "Lỗi kết nối máy chủ khi gọi Gemini. Vui lòng thử lại.",
      });
    } finally {
      setIsOptimizing(false);
    }
  };

  const handleUndoOptimization = () => {
    if (previousRawText !== null) {
      setText(previousRawText);
      setPreviousRawText(null);
      setStatusNotice(null);
    }
  };

  const handleGenerateLocalAudio = async (trimmed: string, profile: VoiceProfile) => {
    const baseUrl = normalizeLocalServerUrl(localConfig.url);
    if (!baseUrl) {
      setStatusNotice({
        type: "error",
        message: "Địa chỉ máy chủ AI Local chưa hợp lệ. Hãy kiểm tra lại trong tab Cài Đặt API.",
        actionTab: "settings",
        actionLabel: "Mở cài đặt Local AI",
      });
      return;
    }

    const sampleKey = profile.localSampleKey || profile.voiceId;
    const storedSample = await getLocalAudioSample(sampleKey);
    if (!storedSample) {
      setStatusNotice({
        type: "error",
        message:
          "Không tìm thấy tệp mẫu giọng của hồ sơ này trong trình duyệt. Hãy tạo lại hồ sơ giọng Offline ở tab Quản Lý Hồ Sơ Giọng.",
        actionTab: "profiles",
        actionLabel: "Tạo lại mẫu giọng",
      });
      return;
    }

    setIsGenerating(true);
    setStatusNotice(null);

    try {
      const formData = new FormData();
      formData.append("text", trimmed);
      formData.append("model", localConfig.model);
      formData.append("language", "vi");
      formData.append("speed", String(settings.speed));
      if (profile.refText) {
        formData.append("ref_text", profile.refText);
      }
      formData.append(
        "speaker_wav",
        storedSample.blob,
        storedSample.fileName || "speaker.webm"
      );

      const response = await fetch(`${baseUrl}/tts`, {
        method: "POST",
        body: formData,
      });

      if (!response.ok) {
        let detail = "Máy chủ AI Local trả về lỗi khi tổng hợp giọng đọc.";
        try {
          const errJson = await response.json();
          if (typeof errJson?.detail === "string") detail = errJson.detail;
        } catch {
          // Keep fallback message
        }
        setStatusNotice({
          type: "error",
          message: detail,
          actionTab: "settings",
          actionLabel: "Kiểm tra máy chủ Local",
        });
        return;
      }

      const audioBlob = await response.blob();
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
      setStatusNotice({
        type: "success",
        message: `Đã tạo âm thanh offline bằng ${localConfig.model === "f5_tts" ? "F5-TTS" : "XTTS-v2"} trên máy tính của bạn.`,
      });
    } catch {
      setStatusNotice({
        type: "error",
        message:
          localConnection.status === "connected"
            ? `Máy chủ Local đã kết nối nhưng gặp lỗi trong lúc tạo giọng (hoặc đang chạy bản local_voice_server.py cũ). Hãy xem chi tiết lỗi trong cửa sổ đen hoặc tải lại tệp local_voice_server.py bản mới (v1.1) ở tab Cài Đặt API.`
            : `Không thể kết nối máy chủ AI Local tại ${baseUrl}. Hãy đảm bảo bạn đang chạy "python local_voice_server.py" trên máy tính.`,
        actionTab: "settings",
        actionLabel: "Mở cài đặt Local AI",
      });
    } finally {
      setIsGenerating(false);
    }
  };

  const handleGenerateGeminiAudio = async (trimmed: string, profile: VoiceProfile) => {
    setIsGenerating(true);
    setStatusNotice(null);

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
      });

      if (!response.ok) {
        let errorMessage = "Không thể tạo âm thanh bằng Gemini TTS lúc này.";
        try {
          const errData = await response.json();
          errorMessage = errData?.error || errorMessage;
        } catch {
          // Keep fallback message
        }
        setStatusNotice({ type: "error", message: errorMessage });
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
      setStatusNotice({
        type: "success",
        message: "Đã tạo âm thanh thành công bằng Gemini TTS tích hợp sẵn. Bạn có thể nghe thử hoặc tải xuống (.wav).",
      });
    } catch {
      setStatusNotice({
        type: "error",
        message: "Mất kết nối máy chủ khi tạo âm thanh bằng Gemini TTS. Vui lòng thử lại.",
      });
    } finally {
      setIsGenerating(false);
    }
  };

  const handleGenerateAudio = async () => {
    const trimmed = text.trim();
    if (!trimmed) {
      setStatusNotice({
        type: "error",
        message: "Vui lòng nhập văn bản cần chuyển đổi thành giọng nói.",
      });
      return;
    }

    if (!selectedProfile) {
      setStatusNotice({
        type: "error",
        message: "Chưa có hồ sơ giọng đọc nào. Vui lòng thêm ít nhất một hồ sơ giọng trước.",
        actionTab: "profiles",
        actionLabel: "Tạo Hồ Sơ Giọng",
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
      setStatusNotice({
        type: "error",
        message:
          "Bạn chưa thiết lập ElevenLabs API Key. Hãy nhập khóa API hoặc chọn một hồ sơ giọng Local AI (Offline).",
        actionTab: "settings",
        actionLabel: "Mở Cài Đặt API",
      });
      return;
    }

    setIsGenerating(true);
    setStatusNotice(null);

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
      });

      if (!response.ok) {
        let errorMessage = "Không thể tạo âm thanh từ ElevenLabs.";
        let errorCode = "";
        try {
          const errData = await response.json();
          errorMessage = errData?.error || errorMessage;
          errorCode = errData?.code || "";
        } catch {
          // Fallback to default message
        }

        const actionTab: TabId | undefined =
          errorCode === "INVALID_API_KEY" ||
          errorCode === "MISSING_API_KEY" ||
          errorCode === "QUOTA_EXCEEDED"
            ? "settings"
            : errorCode === "INVALID_VOICE_ID"
              ? "profiles"
              : undefined;

        const actionLabel =
          actionTab === "settings"
            ? "Kiểm tra API Key"
            : actionTab === "profiles"
              ? "Kiểm tra Voice ID"
              : undefined;

        setStatusNotice({
          type: "error",
          message: errorMessage,
          actionTab,
          actionLabel,
        });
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
      setStatusNotice({
        type: "success",
        message: "Đã tạo file âm thanh thành công. Bạn có thể nghe thử hoặc tải xuống định dạng MP3.",
      });
    } catch {
      setStatusNotice({
        type: "error",
        message: "Mất kết nối trong quá trình tạo âm thanh. Vui lòng thử lại.",
      });
    } finally {
      setIsGenerating(false);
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

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-8 items-start">
      {/* Left column: Script Editor + Audio Result & Session History */}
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
              {!text.trim() && (
                <button
                  type="button"
                  onClick={() => {
                    setText(SAMPLE_VIETNAMESE_SCRIPT);
                    setPreviousRawText(null);
                    setStatusNotice(null);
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
                    setStatusNotice(null);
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

          {/* Inline Error / Success Notice */}
          {statusNotice && (
            <div
              role="status"
              className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-xl border text-sm ${
                statusNotice.type === "error"
                  ? "bg-red-950/35 border-red-500/30 text-red-200"
                  : "bg-emerald-950/30 border-emerald-500/25 text-emerald-200"
              }`}
            >
              <div className="flex items-start gap-2.5">
                {statusNotice.type === "error" ? (
                  <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                ) : (
                  <Sparkles className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                )}
                <span className="leading-snug">{statusNotice.message}</span>
              </div>
              {statusNotice.actionTab && statusNotice.actionLabel && (
                <button
                  type="button"
                  onClick={() => onNavigateTab(statusNotice.actionTab!)}
                  className="text-xs font-semibold text-amber-400 hover:text-amber-300 underline underline-offset-4 whitespace-nowrap shrink-0 self-start sm:self-center cursor-pointer"
                >
                  {statusNotice.actionLabel}
                </button>
              )}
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
                Chọn hồ sơ giọng đọc (Local AI Offline hoặc ElevenLabs), điều chỉnh thông số bên phải rồi nhấn “Tạo Âm Thanh”.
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
                  {isLocalProfile ? "Đang tổng hợp trên máy Local..." : "Đang tạo âm thanh..."}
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
