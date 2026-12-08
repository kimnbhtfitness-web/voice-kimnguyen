import { FormEvent, useEffect, useState } from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Cloud,
  Copy,
  Cpu,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Trash2,
} from "lucide-react";
import {
  ElevenLabsConnection,
  LocalModelId,
  LocalServerConfig,
  LocalServerConnection,
} from "../types";
import { normalizeLocalServerUrl } from "../lib/storage";
import {
  LOCAL_REQUIREMENTS_TXT,
  LOCAL_VOICE_SERVER_PY,
  downloadTextFile,
} from "../lib/localServerTemplate";

interface ApiSettingsTabProps {
  apiKey: string;
  connection: ElevenLabsConnection;
  onSaveApiKey: (nextKey: string) => Promise<void>;
  onTestConnection: (keyToCheck?: string) => Promise<void>;
  onClearApiKey: () => void;
  localConfig: LocalServerConfig;
  localConnection: LocalServerConnection;
  onSaveLocalConfig: (nextConfig: LocalServerConfig) => Promise<void>;
  onTestLocalServer: (urlToCheck?: string) => Promise<void>;
}

function formatResetDate(unix: number | null | undefined): string {
  if (!unix) return "Chưa rõ";
  try {
    return new Intl.DateTimeFormat("vi-VN", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    }).format(new Date(unix * 1000));
  } catch {
    return "Chưa rõ";
  }
}

const SETUP_COMMANDS = `pip install -r requirements-local.txt
python local_voice_server_v1_1.py`;

export function ApiSettingsTab({
  apiKey,
  connection,
  onSaveApiKey,
  onTestConnection,
  onClearApiKey,
  localConfig,
  localConnection,
  onSaveLocalConfig,
  onTestLocalServer,
}: ApiSettingsTabProps) {
  const [section, setSection] = useState<"local" | "elevenlabs">("local");

  // ElevenLabs state
  const [inputKey, setInputKey] = useState(apiKey);
  const [showKey, setShowKey] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  // Local AI Server state
  const [localUrl, setLocalUrl] = useState(localConfig.url);
  const [localModel, setLocalModel] = useState<LocalModelId>(localConfig.model);
  const [localSavedNotice, setLocalSavedNotice] = useState<string | null>(null);
  const [localUrlError, setLocalUrlError] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);

  useEffect(() => {
    setInputKey(apiKey);
  }, [apiKey]);

  useEffect(() => {
    setLocalUrl(localConfig.url);
    setLocalModel(localConfig.model);
  }, [localConfig]);

  const handleElevenLabsSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSavedNotice(null);
    setConfirmClear(false);

    const trimmed = inputKey.trim();
    if (!trimmed) {
      onClearApiKey();
      setSavedNotice("Đã xóa ElevenLabs API Key khỏi trình duyệt.");
      return;
    }

    await onSaveApiKey(trimmed);
    setSavedNotice("Đã lưu cài đặt vào trình duyệt và kiểm tra kết nối ElevenLabs.");
  };

  const handleClear = () => {
    setInputKey("");
    setConfirmClear(false);
    setSavedNotice("Đã xóa ElevenLabs API Key khỏi trình duyệt.");
    onClearApiKey();
  };

  const handleLocalSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLocalSavedNotice(null);
    setLocalUrlError(null);

    const normalized = normalizeLocalServerUrl(localUrl);
    if (!normalized) {
      setLocalUrlError("Địa chỉ máy chủ phải bắt đầu bằng http:// hoặc https:// (VD: http://127.0.0.1:8765).");
      return;
    }

    setLocalUrl(normalized);
    await onSaveLocalConfig({ url: normalized, model: localModel });
    setLocalSavedNotice("Đã lưu cấu hình máy chủ Local và kiểm tra kết nối.");
  };

  const handleCopyCommands = async () => {
    try {
      await navigator.clipboard.writeText(SETUP_COMMANDS);
      setCopiedCmd(true);
      window.setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      // Clipboard may be restricted
    }
  };

  const usedPercent =
    connection.status === "connected" &&
    connection.characterLimit &&
    connection.characterLimit > 0
      ? Math.min(100, Math.round(((connection.characterCount || 0) / connection.characterLimit) * 100))
      : 0;

  return (
    <div className="flex flex-col gap-6">
      {/* Segmented Section Switch */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/[0.08] pb-5">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#F1F3F5]">
            Cài đặt động cơ giọng nói
          </h1>
          <p className="text-sm text-[#949CA9] mt-0.5">
            Chạy hoàn toàn Offline trên máy tính cá nhân (XTTS-v2 / F5-TTS) hoặc kết nối ElevenLabs Cloud.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Chọn loại động cơ"
          className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#12151C] border border-white/[0.08] self-start"
        >
          <button
            type="button"
            role="tab"
            aria-selected={section === "local"}
            onClick={() => setSection("local")}
            className={`h-9 px-3.5 rounded-md text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer ${
              section === "local"
                ? "bg-amber-500 text-[#0B0D11]"
                : "text-[#949CA9] hover:text-[#F1F3F5]"
            }`}
          >
            <Cpu className="w-3.5 h-3.5" />
            <span>Local AI (Offline GPU)</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={section === "elevenlabs"}
            onClick={() => setSection("elevenlabs")}
            className={`h-9 px-3.5 rounded-md text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer ${
              section === "elevenlabs"
                ? "bg-amber-500 text-[#0B0D11]"
                : "text-[#949CA9] hover:text-[#F1F3F5]"
            }`}
          >
            <Cloud className="w-3.5 h-3.5" />
            <span>ElevenLabs API</span>
          </button>
        </div>
      </div>

      {section === "local" ? (
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_400px] gap-8 items-start">
          {/* Left: Local AI Server Config + Downloadable Offline Starter Kit */}
          <section className="flex flex-col gap-6">
            <form
              onSubmit={handleLocalSubmit}
              className="bg-[#12151C] border border-white/[0.08] rounded-xl p-5 sm:p-6 flex flex-col gap-5"
            >
              <div>
                <h2 className="text-base font-semibold text-[#F1F3F5]">
                  Kết nối máy chủ AI chạy trên máy tính (Offline 100%)
                </h2>
                <p className="text-xs text-[#949CA9] mt-1 leading-relaxed">
                  Giọng thật và kịch bản của bạn được xử lý trực tiếp bởi GPU trên máy cá nhân thông qua bộ mã nguồn mở — không trả phí theo ký tự và không gửi dữ liệu giọng ra bên ngoài.
                </p>
              </div>

              <div className="flex flex-col gap-2">
                <label htmlFor="local-server-url" className="text-xs font-medium text-[#D4D8E0]">
                  Địa chỉ máy chủ Local
                </label>
                <input
                  id="local-server-url"
                  type="url"
                  value={localUrl}
                  onChange={(e) => {
                    setLocalUrl(e.target.value);
                    setLocalUrlError(null);
                    setLocalSavedNotice(null);
                  }}
                  placeholder="http://127.0.0.1:8765"
                  className="w-full h-11 px-3.5 rounded-lg bg-[#0B0D11] border border-white/[0.12] focus:border-amber-500 focus:outline-none text-sm font-mono text-[#F1F3F5] placeholder:text-[#5B6373]"
                />
                {localUrlError && (
                  <p className="text-xs text-red-300">{localUrlError}</p>
                )}
              </div>

              <div className="flex flex-col gap-2">
                <span className="text-xs font-medium text-[#D4D8E0]">
                  Mô hình nhân bản giọng mặc định
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setLocalModel("xtts_v2")}
                    className={`p-3.5 rounded-xl border text-left transition-colors cursor-pointer ${
                      localModel === "xtts_v2"
                        ? "bg-amber-500/[0.1] border-amber-500/50 text-[#F1F3F5]"
                        : "bg-[#0B0D11] border-white/[0.08] text-[#949CA9] hover:border-white/[0.18]"
                    }`}
                  >
                    <p className="text-sm font-semibold">Coqui XTTS-v2</p>
                    <p className="text-xs text-[#858E9E] mt-1 leading-snug">
                      Hỗ trợ tiếng Việt sẵn, chỉ cần 10–15 giây mẫu giọng, không bắt buộc nhập lời mẫu.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setLocalModel("f5_tts")}
                    className={`p-3.5 rounded-xl border text-left transition-colors cursor-pointer ${
                      localModel === "f5_tts"
                        ? "bg-amber-500/[0.1] border-amber-500/50 text-[#F1F3F5]"
                        : "bg-[#0B0D11] border-white/[0.08] text-[#949CA9] hover:border-white/[0.18]"
                    }`}
                  >
                    <p className="text-sm font-semibold">F5-TTS (Vietnamese)</p>
                    <p className="text-xs text-[#858E9E] mt-1 leading-snug">
                      Nhịp đọc tiếng Việt rất tự nhiên khi dùng kèm checkpoint tiếng Việt và lời thoại mẫu.
                    </p>
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="submit"
                  disabled={localConnection.status === "checking"}
                  className="h-11 px-5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-[#0B0D11] text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
                >
                  {localConnection.status === "checking" ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <ShieldCheck className="w-4 h-4" />
                  )}
                  <span>Lưu & Kiểm tra kết nối</span>
                </button>

                <button
                  type="button"
                  onClick={() => onTestLocalServer(localUrl)}
                  disabled={localConnection.status === "checking"}
                  className="h-11 px-4 rounded-lg bg-white/[0.06] hover:bg-white/[0.11] disabled:opacity-45 border border-white/[0.1] text-sm font-medium text-[#F1F3F5] inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
                >
                  <RefreshCw
                    className={`w-4 h-4 text-amber-400 ${
                      localConnection.status === "checking" ? "animate-spin" : ""
                    }`}
                  />
                  <span>Thử kết nối ngay</span>
                </button>
              </div>

              {localSavedNotice && (
                <p className="text-xs text-[#949CA9]">{localSavedNotice}</p>
              )}
            </form>

            {/* Downloadable Offline Starter Kit */}
            <div className="bg-[#12151C] border border-white/[0.08] rounded-xl p-5 sm:p-6 flex flex-col gap-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-[#F1F3F5]">
                    Bộ cài máy chủ Local (3 bước trên máy tính cá nhân)
                  </h2>
                  <p className="text-xs text-[#949CA9] mt-0.5">
                    Cần máy tính có Python 3.10–3.11 (khuyên dùng card đồ họa NVIDIA GPU ≥ 6GB VRAM hoặc Apple Silicon).
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => downloadTextFile("local_voice_server_v1_1.py", LOCAL_VOICE_SERVER_PY)}
                  className="h-10 px-4 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] border border-white/[0.12] text-xs font-semibold text-[#F1F3F5] inline-flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <Download className="w-4 h-4 text-amber-400" />
                  <span>Tải local_voice_server_v1_1.py</span>
                </button>

                <button
                  type="button"
                  onClick={() => downloadTextFile("requirements-local.txt", LOCAL_REQUIREMENTS_TXT)}
                  className="h-10 px-4 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.1] text-xs font-medium text-[#D4D8E0] inline-flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <Download className="w-4 h-4 text-amber-400" />
                  <span>Tải requirements-local.txt</span>
                </button>
              </div>

              <div className="rounded-lg bg-[#0B0D11] border border-white/[0.08] p-4 flex flex-col gap-2.5">
                <div className="flex items-center justify-between text-xs text-[#949CA9]">
                  <span className="inline-flex items-center gap-1.5 font-medium text-[#D4D8E0]">
                    <Terminal className="w-3.5 h-3.5 text-amber-400" />
                    <span>Lệnh chạy trong thư mục chứa 2 tệp vừa tải</span>
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyCommands}
                    className="inline-flex items-center gap-1 text-xs text-amber-400 hover:text-amber-300 cursor-pointer"
                  >
                    {copiedCmd ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedCmd ? "Đã sao chép" : "Sao chép"}</span>
                  </button>
                </div>
                <pre className="text-xs font-mono text-[#E2E6EE] overflow-x-auto leading-relaxed">
                  {SETUP_COMMANDS}
                </pre>
              </div>

              <ol className="text-xs text-[#949CA9] space-y-1.5 list-decimal list-inside leading-relaxed">
                <li>Tải cả 2 tệp trên vào cùng một thư mục trên máy tính và cài đặt FFmpeg nếu dùng file `.mp3` / thu âm từ trình duyệt.</li>
                <li>Mở Terminal/Command Prompt tại thư mục đó, chạy 2 lệnh cài đặt và khởi chạy máy chủ ở cổng <span className="font-mono text-[#D4D8E0]">8765</span>.</li>
                <li>Quay lại đây bấm <span className="text-[#F1F3F5] font-medium">Thử kết nối ngay</span>, sau đó vào tab <span className="text-[#F1F3F5] font-medium">Quản Lý Hồ Sơ Giọng</span> để thu âm giọng thật của bạn và dùng cho mọi kịch bản.</li>
              </ol>
            </div>
          </section>

          {/* Right: Live Local Server Status */}
          <aside className="bg-[#12151C] border border-white/[0.08] rounded-xl p-5 flex flex-col gap-5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#F1F3F5]">Trạng thái máy chủ Local</h2>
              {localConnection.status === "checking" && (
                <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
              )}
            </div>

            {localConnection.status === "idle" && (
              <div className="flex flex-col gap-2 text-xs text-[#949CA9] leading-relaxed">
                <div className="flex items-center gap-2 text-[#D4D8E0] font-medium text-sm">
                  <AlertCircle className="w-4 h-4 text-[#788191] shrink-0" />
                  <span>Chưa kiểm tra kết nối</span>
                </div>
                <p>
                  Khởi chạy <span className="font-mono text-[#D4D8E0]">local_voice_server_v1_1.py</span> trên máy tính cá nhân rồi bấm “Thử kết nối ngay”.
                </p>
              </div>
            )}

            {localConnection.status === "checking" && (
              <div className="flex items-center gap-2.5 text-sm text-[#D4D8E0]">
                <Loader2 className="w-4 h-4 animate-spin text-amber-400 shrink-0" />
                <span>Đang kết nối tới {localConfig.url}...</span>
              </div>
            )}

            {localConnection.status === "error" && (
              <div className="bg-red-950/35 border border-red-500/30 rounded-lg p-4 flex flex-col gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-red-200">
                  <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
                  <span>Không tìm thấy máy chủ Local</span>
                </div>
                <p className="text-xs text-red-200/90 leading-relaxed">
                  {localConnection.errorMessage}
                </p>
              </div>
            )}

            {localConnection.status === "connected" && (
              <div className="flex flex-col gap-4">
                <div className="bg-emerald-950/30 border border-emerald-500/25 rounded-lg p-3.5 flex items-center gap-2.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-emerald-200">Máy chủ Local sẵn sàng</p>
                    <p className="text-xs text-emerald-300/80 mt-0.5 font-mono truncate">
                      {localConfig.url}
                    </p>
                  </div>
                </div>

                <div className="divide-y divide-white/[0.06] text-xs">
                  <div className="py-2.5 flex items-center justify-between gap-2">
                    <span className="text-[#949CA9]">Thiết bị xử lý</span>
                    <span className="font-mono text-[#F1F3F5] truncate">
                      {localConnection.device || "CPU"}
                    </span>
                  </div>
                  <div className="py-2.5 flex items-center justify-between gap-2">
                    <span className="text-[#949CA9]">Động cơ đã cài</span>
                    <span className="font-mono text-[#F1F3F5]">
                      {localConnection.activeModels && localConnection.activeModels.length > 0
                        ? localConnection.activeModels.join(" · ")
                        : "Chưa cài thư viện TTS"}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </aside>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_400px] gap-8 items-start">
          {/* Left: ElevenLabs API Key Configuration Form */}
          <section className="flex flex-col gap-6">
            <form
              onSubmit={handleElevenLabsSubmit}
              className="bg-[#12151C] border border-white/[0.08] rounded-xl p-5 sm:p-6 flex flex-col gap-5"
            >
              <div>
                <h2 className="text-base font-semibold text-[#F1F3F5]">
                  Cài đặt kết nối ElevenLabs (Cloud)
                </h2>
                <p className="text-xs text-[#949CA9] mt-1 leading-relaxed">
                  Nhập khóa API ElevenLabs cá nhân để tạo giọng nói bằng mô hình{" "}
                  <span className="font-mono text-[#D4D8E0]">eleven_multilingual_v2</span>. Khóa chỉ lưu trong trình duyệt (<span className="font-mono text-[#D4D8E0]">localStorage</span>).
                </p>
              </div>

              <div className="flex flex-col gap-2">
                <label htmlFor="elevenlabs-api-key" className="text-sm font-medium text-[#F1F3F5]">
                  ElevenLabs API Key
                </label>

                <div className="relative flex items-center">
                  <KeyRound className="w-4 h-4 text-[#788191] absolute left-3.5 pointer-events-none" />
                  <input
                    id="elevenlabs-api-key"
                    type={showKey ? "text" : "password"}
                    value={inputKey}
                    onChange={(e) => {
                      setInputKey(e.target.value);
                      setSavedNotice(null);
                    }}
                    placeholder="sk_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                    autoComplete="off"
                    spellCheck={false}
                    className="w-full h-12 pl-10 pr-12 rounded-lg bg-[#0B0D11] border border-white/[0.12] focus:border-amber-500 focus:outline-none text-sm font-mono text-[#F1F3F5] placeholder:text-[#5B6373]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((prev) => !prev)}
                    aria-label={showKey ? "Ẩn API Key" : "Hiện API Key"}
                    title={showKey ? "Ẩn API Key" : "Hiện API Key"}
                    className="absolute right-2 w-9 h-9 rounded-md text-[#949CA9] hover:text-[#F1F3F5] hover:bg-white/[0.06] flex items-center justify-center transition-colors cursor-pointer"
                  >
                    {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <p className="text-xs text-[#788191]">
                  Lấy API Key tại trang quản trị tài khoản ElevenLabs (Profile → API Keys).
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="submit"
                  disabled={connection.status === "checking"}
                  className="h-11 px-5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-[#0B0D11] text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
                >
                  {connection.status === "checking" ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <ShieldCheck className="w-4 h-4" />
                  )}
                  <span>Lưu cài đặt</span>
                </button>

                <button
                  type="button"
                  onClick={() => onTestConnection(inputKey.trim())}
                  disabled={connection.status === "checking" || !inputKey.trim()}
                  className="h-11 px-4 rounded-lg bg-white/[0.06] hover:bg-white/[0.11] disabled:opacity-45 disabled:pointer-events-none border border-white/[0.1] text-sm font-medium text-[#F1F3F5] inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
                >
                  <RefreshCw
                    className={`w-4 h-4 text-amber-400 ${connection.status === "checking" ? "animate-spin" : ""}`}
                  />
                  <span>Kiểm tra kết nối</span>
                </button>

                {apiKey && !confirmClear && (
                  <button
                    type="button"
                    onClick={() => setConfirmClear(true)}
                    className="h-11 px-3.5 rounded-lg text-xs font-medium text-[#949CA9] hover:text-red-300 hover:bg-red-950/30 inline-flex items-center gap-1.5 transition-colors ml-auto whitespace-nowrap cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Xóa khóa</span>
                  </button>
                )}

                {confirmClear && (
                  <div className="flex items-center gap-2 ml-auto">
                    <button
                      type="button"
                      onClick={handleClear}
                      className="h-9 px-3 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
                    >
                      Xác nhận xóa
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClear(false)}
                      className="h-9 px-3 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-[#D4D8E0] text-xs font-medium transition-colors whitespace-nowrap cursor-pointer"
                    >
                      Hủy
                    </button>
                  </div>
                )}
              </div>

              {savedNotice && <p className="text-xs text-[#949CA9] pt-1">{savedNotice}</p>}
            </form>

            {/* Troubleshooting */}
            <div className="flex flex-col gap-3 pt-2">
              <h2 className="text-sm font-semibold text-[#F1F3F5]">
                Hướng dẫn xử lý lỗi thường gặp
              </h2>
              <div className="border-t border-white/[0.08] divide-y divide-white/[0.06] text-xs">
                <div className="py-3 grid grid-cols-1 sm:grid-cols-[180px_1fr] gap-1 sm:gap-4">
                  <span className="font-medium text-[#D4D8E0]">Sai API Key (401)</span>
                  <span className="text-[#949CA9] leading-relaxed">
                    Kiểm tra lại xem khóa có bị thiếu ký tự đầu/cuối hoặc đã bị thu hồi trên trang ElevenLabs hay chưa.
                  </span>
                </div>
                <div className="py-3 grid grid-cols-1 sm:grid-cols-[180px_1fr] gap-1 sm:gap-4">
                  <span className="font-medium text-[#D4D8E0]">Sai Voice ID (404)</span>
                  <span className="text-[#949CA9] leading-relaxed">
                    Voice ID không tồn tại hoặc chưa được thêm vào thư viện Voices của tài khoản ElevenLabs hiện tại.
                  </span>
                </div>
                <div className="py-3 grid grid-cols-1 sm:grid-cols-[180px_1fr] gap-1 sm:gap-4">
                  <span className="font-medium text-[#D4D8E0]">Hết hạn mức ký tự</span>
                  <span className="text-[#949CA9] leading-relaxed">
                    Độ dài văn bản vượt quá số ký tự còn lại trong chu kỳ thanh toán. Hãy chia nhỏ kịch bản hoặc chuyển sang máy chủ Local AI.
                  </span>
                </div>
              </div>
            </div>
          </section>

          {/* Right: Live ElevenLabs Connection & Quota */}
          <aside className="bg-[#12151C] border border-white/[0.08] rounded-xl p-5 flex flex-col gap-5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#F1F3F5]">Trạng thái ElevenLabs</h2>
              {connection.status === "checking" && (
                <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
              )}
            </div>

            {connection.status === "idle" && (
              <div className="flex flex-col gap-2 text-xs text-[#949CA9] leading-relaxed">
                <div className="flex items-center gap-2 text-[#D4D8E0] font-medium text-sm">
                  <AlertCircle className="w-4 h-4 text-[#788191] shrink-0" />
                  <span>Chưa cấu hình ElevenLabs API Key</span>
                </div>
                <p>
                  Nhập khóa API bên trái và nhấn “Lưu cài đặt” để xác thực tài khoản và hiển thị hạn mức ký tự còn lại.
                </p>
              </div>
            )}

            {connection.status === "checking" && (
              <div className="flex items-center gap-2.5 text-sm text-[#D4D8E0]">
                <Loader2 className="w-4 h-4 animate-spin text-amber-400 shrink-0" />
                <span>Đang xác thực khóa API với ElevenLabs...</span>
              </div>
            )}

            {connection.status === "error" && (
              <div className="bg-red-950/35 border border-red-500/30 rounded-lg p-4 flex flex-col gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-red-200">
                  <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
                  <span>Kết nối thất bại</span>
                </div>
                <p className="text-xs text-red-200/90 leading-relaxed">
                  {connection.errorMessage || "Không thể xác thực ElevenLabs API Key."}
                </p>
              </div>
            )}

            {connection.status === "connected" && (
              <div className="flex flex-col gap-4">
                <div className="bg-emerald-950/30 border border-emerald-500/25 rounded-lg p-3.5 flex items-center gap-2.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-emerald-200">Kết nối thành công</p>
                    <p className="text-xs text-emerald-300/80 mt-0.5 capitalize">
                      Gói tài khoản: {connection.tier || "Standard"}
                    </p>
                  </div>
                </div>

                <div className="flex flex-col gap-2">
                  <div className="flex items-baseline justify-between text-xs">
                    <span className="text-[#949CA9]">Hạn mức ký tự đã dùng</span>
                    <span className="font-mono tabular-nums text-[#F1F3F5] font-medium">
                      {(connection.characterCount ?? 0).toLocaleString("vi-VN")} /{" "}
                      {(connection.characterLimit ?? 0).toLocaleString("vi-VN")}
                    </span>
                  </div>

                  <div className="w-full h-2 rounded-full bg-white/[0.08] overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${
                        usedPercent >= 90 ? "bg-red-500" : usedPercent >= 75 ? "bg-amber-500" : "bg-emerald-500"
                      }`}
                      style={{ width: `${usedPercent}%` }}
                    />
                  </div>

                  <div className="flex items-center justify-between text-xs text-[#949CA9] font-mono tabular-nums pt-0.5">
                    <span>
                      Còn lại: {(connection.remainingCharacters ?? 0).toLocaleString("vi-VN")} ký tự
                    </span>
                    <span>{usedPercent}%</span>
                  </div>
                </div>

                {connection.remainingCharacters !== undefined && connection.remainingCharacters <= 0 && (
                  <div className="bg-amber-950/40 border border-amber-500/30 rounded-lg p-3 text-xs text-amber-200 leading-relaxed">
                    Cảnh báo: Tài khoản đã hết hạn mức ký tự khả dụng trong kỳ này.
                  </div>
                )}

                <div className="pt-2 border-t border-white/[0.06] flex items-center justify-between text-xs">
                  <span className="text-[#949CA9]">Làm mới hạn mức</span>
                  <span className="font-mono tabular-nums text-[#D4D8E0]">
                    {formatResetDate(connection.nextResetUnix)}
                  </span>
                </div>
              </div>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
