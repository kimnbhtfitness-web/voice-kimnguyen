import { TabId, VoiceProfile } from "../types";
import { getLocalAudioSamples } from "./localAudioDb";
import { normalizeLocalServerUrl } from "./storage";

export type QuickActionKind =
  | "retry"
  | "navigate_settings"
  | "navigate_profiles"
  | "download_local_server"
  | "switch_gemini_voice"
  | "add_punctuation"
  | "shorten_script"
  | "run_self_check";

export interface DiagnosticQuickAction {
  kind: QuickActionKind;
  label: string;
  primary?: boolean;
  targetTab?: TabId;
}

export interface DiagnosticReport {
  severity: "error" | "warning" | "info";
  code: string;
  title: string;
  cause: string;
  suggestions: string[];
  quickActions: DiagnosticQuickAction[];
  technicalDetail?: string;
}

export interface LocalHealthProbe {
  reachable: boolean;
  version?: string;
  device?: string;
  models?: string[];
  ffmpegAvailable?: boolean;
  busy?: boolean;
  error?: string;
}

export interface LocalJobStatus {
  busy: boolean;
  stage: string;
  message: string;
  chunkIndex?: number;
  chunkTotal?: number;
  tokensGenerated?: number;
  maxTokens?: number;
  elapsedSec?: number;
  startedAt?: number;
  modelLoaded?: boolean;
  warmingUp?: boolean;
  lastError?: string | null;
}

export interface SystemCheckItem {
  id: string;
  label: string;
  status: "ok" | "warning" | "error";
  summary: string;
  fixHint?: string;
  quickAction?: DiagnosticQuickAction;
}

export const LATEST_LOCAL_SERVER_VERSION = "1.5.2";

function isVersionOutdated(version?: string): boolean {
  if (!version) return true;
  const parse = (v: string) => v.split(".").map((n) => parseInt(n, 10) || 0);
  const cur = parse(version);
  const latest = parse(LATEST_LOCAL_SERVER_VERSION);
  for (let i = 0; i < 3; i++) {
    if ((cur[i] || 0) < (latest[i] || 0)) return true;
    if ((cur[i] || 0) > (latest[i] || 0)) return false;
  }
  return false;
}

export async function probeLocalServerHealth(localUrl: string, timeoutMs = 4500): Promise<LocalHealthProbe> {
  const baseUrl = normalizeLocalServerUrl(localUrl);
  if (!baseUrl) {
    return { reachable: false, error: "URL máy chủ Local không hợp lệ." };
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}/health`, {
      method: "GET",
      signal: controller.signal,
    });
    if (!res.ok) {
      return { reachable: false, error: `HTTP ${res.status}` };
    }
    const data = await res.json();
    return {
      reachable: Boolean(data?.ok),
      version: typeof data?.version === "string" ? data.version : undefined,
      device: typeof data?.device === "string" ? data.device : undefined,
      models: Array.isArray(data?.models) ? data.models : [],
      ffmpegAvailable: typeof data?.ffmpegAvailable === "boolean" ? data.ffmpegAvailable : undefined,
      busy: Boolean(data?.busy),
    };
  } catch (err: unknown) {
    return {
      reachable: false,
      error: (err as Error)?.name === "AbortError" ? "Quá thời gian phản hồi (/health)" : "Không thể kết nối cổng 8765",
    };
  } finally {
    window.clearTimeout(timer);
  }
}

export async function pollLocalServerStatus(localUrl: string): Promise<LocalJobStatus | null> {
  const baseUrl = normalizeLocalServerUrl(localUrl);
  if (!baseUrl) return null;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(`${baseUrl}/status`, {
      method: "GET",
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (typeof data?.stage === "string") {
      return data as LocalJobStatus;
    }
    return null;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

export function classifyBackendApiError(params: {
  feature: "gemini_optimize" | "gemini_tts" | "elevenlabs_tts";
  response?: Response;
  rawBody?: string;
  parsedJson?: Record<string, unknown> | null;
  thrownError?: unknown;
}): DiagnosticReport {
  const { feature, response, rawBody = "", parsedJson, thrownError } = params;
  const status = response?.status;
  const contentType = response?.headers?.get("content-type") || "";
  const isHtmlOrMissingRoute =
    status === 404 ||
    status === 405 ||
    (rawBody.trim().startsWith("<!") || contentType.includes("text/html"));

  const host = typeof window !== "undefined" ? window.location.hostname : "";
  const isVercelLikeStatic = host.includes("vercel.app") || host.includes("netlify.app") || host.includes("github.io");

  const featureName =
    feature === "gemini_optimize"
      ? "Tối ưu văn nói bằng Gemini"
      : feature === "gemini_tts"
        ? "Tạo giọng nói bằng Gemini TTS"
        : "Tạo giọng nói bằng ElevenLabs";

  if (isHtmlOrMissingRoute) {
    return {
      severity: "error",
      code: "STATIC_HOST_NO_BACKEND",
      title: `Không tìm thấy máy chủ backend cho "${featureName}"`,
      cause: isVercelLikeStatic
        ? `Bạn đang mở trang trên tên miền tĩnh (${host}) vốn chỉ chứa giao diện web mà không có máy chủ Express (/api/*), nên yêu cầu gọi API trả về mã ${status || "HTML 404"}.`
        : `Đường dẫn máy chủ /api không tồn tại hoặc trả về trang HTML thay vì JSON (HTTP ${status || "N/A"}).`,
      suggestions: [
        "Nếu muốn dùng Gemini (Tối ưu văn nói hoặc Gemini TTS), hãy mở ứng dụng trực tiếp trên đường link bản đầy đủ (AI Studio Preview hoặc Cloud Run có chạy server.ts).",
        "Trên trang web tĩnh hiện tại, bạn vẫn có thể dùng giọng [Offline] chạy trực tiếp qua máy chủ Local Python trên máy tính (127.0.0.1:8765).",
      ],
      quickActions: [
        { kind: "run_self_check", label: "Kiểm tra toàn bộ hệ thống", primary: true },
        { kind: "navigate_settings", label: "Mở cài đặt Local AI", targetTab: "settings" },
      ],
      technicalDetail: `Host: ${host || "unknown"} · HTTP ${status || "N/A"} · Content-Type: ${contentType || "unknown"}`,
    };
  }

  const code = typeof parsedJson?.code === "string" ? parsedJson.code : "";
  const serverMsg = typeof parsedJson?.error === "string" ? parsedJson.error : "";

  if (code === "MISSING_GEMINI_KEY") {
    return {
      severity: "error",
      code,
      title: "Máy chủ chưa được gắn khóa Gemini API",
      cause: serverMsg || "Biến môi trường GEMINI_API_KEY chưa được thiết lập trên máy chủ backend.",
      suggestions: [
        "Mở mục Settings → Secrets trên nền tảng lưu trữ và kiểm tra biến GEMINI_API_KEY.",
        "Sau khi cấu hình xong, tải lại trang rồi bấm Thử lại.",
      ],
      quickActions: [{ kind: "retry", label: "Thử lại", primary: true }],
      technicalDetail: `HTTP ${status} · ${code}`,
    };
  }

  if (code === "API_KEY_INVALID" || status === 403) {
    return {
      severity: "error",
      code: code || "API_KEY_INVALID",
      title: "Khóa API không hợp lệ hoặc bị từ chối quyền",
      cause: serverMsg || "Khóa API hiện tại không có quyền gọi dịch vụ này.",
      suggestions: [
        feature === "elevenlabs_tts"
          ? "Kiểm tra lại ElevenLabs API Key trong tab Cài Đặt API (tránh dính khoảng trắng đầu/cuối)."
          : "Kiểm tra lại GEMINI_API_KEY trong Settings → Secrets và đảm bảo khóa chưa bị thu hồi.",
      ],
      quickActions:
        feature === "elevenlabs_tts"
          ? [{ kind: "navigate_settings", label: "Mở Cài Đặt API", primary: true, targetTab: "settings" }]
          : [{ kind: "retry", label: "Thử lại", primary: true }],
      technicalDetail: `HTTP ${status} · ${code || "FORBIDDEN"}`,
    };
  }

  if (code === "RATE_LIMIT" || status === 429) {
    return {
      severity: "warning",
      code: "RATE_LIMIT",
      title: "Vượt giới hạn tốc độ gọi API (429)",
      cause: serverMsg || "Hệ thống đang nhận quá nhiều yêu cầu trong thời gian ngắn.",
      suggestions: [
        "Chờ khoảng 10–15 giây rồi bấm Thử lại.",
        "Nếu cần xử lý văn bản dài liên tục, hãy chia thành từng đoạn nhỏ hơn.",
      ],
      quickActions: [{ kind: "retry", label: "Thử lại ngay", primary: true }],
      technicalDetail: `HTTP 429 · ${code || "RATE_LIMIT"}`,
    };
  }

  if (code === "UPSTREAM_UNAVAILABLE" || status === 503 || status === 502) {
    return {
      severity: "warning",
      code: "UPSTREAM_UNAVAILABLE",
      title: "Dịch vụ AI tạm thời quá tải (503)",
      cause: serverMsg || "Máy chủ Gemini đang có lưu lượng truy cập cao tạm thời.",
      suggestions: [
        "Chờ khoảng 5–10 giây rồi bấm Thử lại (hệ thống đã tự động thử chuyển sang mô hình dự phòng).",
        "Nếu vẫn tiếp diễn, bạn có thể tạo âm thanh trực tiếp không cần qua bước tối ưu.",
      ],
      quickActions: [{ kind: "retry", label: "Thử lại", primary: true }],
      technicalDetail: `HTTP ${status} · ${code || "UNAVAILABLE"}`,
    };
  }

  if (feature === "elevenlabs_tts" && (code === "INVALID_API_KEY" || code === "QUOTA_EXCEEDED" || code === "INVALID_VOICE_ID")) {
    return {
      severity: "error",
      code,
      title:
        code === "QUOTA_EXCEEDED"
          ? "Tài khoản ElevenLabs đã hết hạn mức ký tự"
          : code === "INVALID_VOICE_ID"
            ? "Voice ID không tồn tại trên tài khoản ElevenLabs"
            : "ElevenLabs API Key không hợp lệ",
      cause: serverMsg || "ElevenLabs từ chối yêu cầu tạo giọng nói.",
      suggestions:
        code === "QUOTA_EXCEEDED"
          ? [
              "Rút ngắn văn bản cần đọc hoặc nâng cấp gói ElevenLabs.",
              "Hoặc chuyển sang giọng [Offline] Local AI hoặc [Gemini] tích hợp sẵn để dùng miễn phí.",
            ]
          : code === "INVALID_VOICE_ID"
            ? [
                "Vào tab Quản Lý Hồ Sơ Giọng và kiểm tra lại mã Voice ID.",
                "Hoặc dùng nút Đồng bộ từ ElevenLabs để tự động nhập đúng Voice ID.",
              ]
            : ["Vào tab Cài Đặt API → ElevenLabs API và dán lại khóa mới nhất."],
      quickActions: [
        {
          kind: code === "INVALID_VOICE_ID" ? "navigate_profiles" : "navigate_settings",
          label: code === "INVALID_VOICE_ID" ? "Mở Quản Lý Hồ Sơ Giọng" : "Mở Cài Đặt API",
          primary: true,
          targetTab: code === "INVALID_VOICE_ID" ? "profiles" : "settings",
        },
        { kind: "switch_gemini_voice", label: "Dùng thử giọng Gemini TTS" },
      ],
      technicalDetail: `HTTP ${status || "N/A"} · ${code}`,
    };
  }

  const errMsg = thrownError instanceof Error ? thrownError.message : "";
  return {
    severity: "error",
    code: code || "BACKEND_NETWORK_ERROR",
    title: `Không thể thực hiện "${featureName}"`,
    cause:
      serverMsg ||
      "Không thể kết nối tới máy chủ backend (có thể do mất mạng, máy chủ đang khởi động lại, hoặc trang đang chạy trên host tĩnh không hỗ trợ /api).",
    suggestions: [
      "Kiểm tra kết nối Internet và thử bấm Thử lại.",
      "Bấm Kiểm tra toàn bộ hệ thống để xác định xem máy chủ /api có đang hoạt động hay không.",
    ],
    quickActions: [
      { kind: "retry", label: "Thử lại", primary: true },
      { kind: "run_self_check", label: "Kiểm tra hệ thống" },
    ],
    technicalDetail: [status ? `HTTP ${status}` : "", errMsg].filter(Boolean).join(" · ") || undefined,
  };
}

export function classifyLocalTtsError(params: {
  reason: "timeout" | "aborted" | "http_error" | "network_error" | "empty_audio" | "server_error";
  detail?: string;
  httpStatus?: number;
  elapsedSec: number;
  text: string;
  health?: LocalHealthProbe | null;
  lastJobStatus?: LocalJobStatus | null;
}): DiagnosticReport {
  const { reason, detail = "", httpStatus, elapsedSec, text, health, lastJobStatus } = params;
  const lowerDetail = detail.toLowerCase();
  const isCpu = !health?.device || health.device.toUpperCase() === "CPU";
  const outdated = health?.reachable && isVersionOutdated(health.version);
  const missingEndingPunct = text.trim().length > 0 && !/[.!?…]$/.test(text.trim());

  if (reason === "aborted") {
    return {
      severity: "info",
      code: "USER_CANCELLED",
      title: "Đã hủy quá trình tạo âm thanh trên máy Local",
      cause: `Bạn đã dừng tác vụ sau ${elapsedSec} giây${lastJobStatus?.message ? ` (đang ở bước: ${lastJobStatus.message})` : ""}.`,
      suggestions: [
        isCpu && text.length > 90
          ? "Máy đang chạy bằng CPU nên hãy chia nhỏ kịch bản (dưới 90 ký tự mỗi đoạn) để tạo nhanh hơn nhiều."
          : "Nếu máy Local bị treo lâu ở cùng một bước, hãy cập nhật bản mới nhất local_voice_server_v1_5.py có nạp sẵn (warm-up) XTTS-v2, KV-Cache và hiển thị tiến độ theo thời gian thực.",
        missingEndingPunct
          ? "Câu của bạn chưa có dấu chấm (.) hoặc dấu hỏi (?) ở cuối — hãy thêm dấu câu để mô hình viXTTS biết điểm dừng đúng lúc."
          : "Bạn cũng có thể thử chuyển sang giọng [Gemini] (chỉ mất ~2 giây) khi cần tạo nhanh.",
      ],
      quickActions: [
        ...(missingEndingPunct ? [{ kind: "add_punctuation" as const, label: "Tự động thêm dấu câu", primary: true }] : []),
        ...(outdated ? [{ kind: "download_local_server" as const, label: "Tải local_voice_server_v1_5.py", primary: !missingEndingPunct }] : []),
        { kind: "retry", label: "Thử tạo lại" },
      ],
      technicalDetail: `Thời gian đã chạy: ${elapsedSec}s · Thiết bị: ${health?.device || "Chưa rõ"} · Server: v${health?.version || "cũ"}`,
    };
  }

  if (reason === "timeout") {
    const suggestions: string[] = [];
    if (outdated) {
      suggestions.push(
        `Máy chủ Local của bạn đang chạy bản cũ (v${health?.version || "< 1.5.2"}). Hãy tải lại file local_voice_server_v1_5.py mới nhất — đã tích hợp nạp sẵn (warm-up) XTTS-v2 khi khởi động, KV-Cache & cache .pt giúp CPU chạy nhanh hơn rõ rệt.`
      );
    }
    if (missingEndingPunct) {
      suggestions.push(
        "Kịch bản hiện tại chưa có dấu chấm (.) hoặc (?) ở cuối câu. Mô hình viXTTS rất dễ đọc kéo dài vô hạn nếu câu không có dấu kết thúc."
      );
    }
    if (isCpu) {
      suggestions.push(
        "Máy tính hiện đang chạy bằng CPU (không có card đồ họa NVIDIA CUDA). Hệ thống đã tự chia đoạn ≤90 ký tự và nới thời gian chờ lên 300 giây — hãy kiểm tra cửa sổ cmd xem mô hình 1.8GB đã nạp xong chưa."
      );
    }
    suggestions.push("Kiểm tra cửa sổ đen (cmd) trên máy tính xem tiến độ `[viXTTS]` có đang tăng token (KV=ON) hay đã báo lỗi đỏ.");

    return {
      severity: "error",
      code: "LOCAL_TIMEOUT",
      title: `Tạo âm thanh trên máy Local quá lâu (đã quá ${elapsedSec} giây)`,
      cause: lastJobStatus?.message
        ? `Máy chủ Local vẫn chưa trả về file WAV sau ${elapsedSec} giây. Bước cuối cùng ghi nhận: "${lastJobStatus.message}".`
        : `Máy chủ Local không phản hồi kết quả sau ${elapsedSec} giây — nguyên nhân thường gặp nhất là chạy trên CPU với bản server cũ (chưa bật warm-up/KV-Cache) hoặc câu thiếu dấu kết thúc.`,
      suggestions,
      quickActions: [
        { kind: "download_local_server", label: "Tải local_voice_server_v1_5.py", primary: true },
        ...(missingEndingPunct ? [{ kind: "add_punctuation" as const, label: "Thêm dấu chấm cuối câu" }] : []),
        ...(text.length > 90 ? [{ kind: "shorten_script" as const, label: "Cắt thử 1 câu ngắn" }] : []),
        { kind: "switch_gemini_voice", label: "Chuyển sang giọng Gemini TTS" },
      ],
      technicalDetail: `Timeout ${elapsedSec}s · Device: ${health?.device || "unknown"} · Server: v${health?.version || "unknown"} · Stage: ${lastJobStatus?.stage || "no_status_endpoint"}`,
    };
  }

  if (lowerDetail.includes("get_seq_length") || lowerDetail.includes("past_key_values")) {
    return {
      severity: "error",
      code: "TRANSFORMERS_CACHE_MISMATCH",
      title: "Lỗi xung đột phiên bản coqui-tts và transformers trên máy Local",
      cause: detail || "Bản máy chủ Local đang chạy chưa có bản vá tương thích `past_key_values` cho `coqui-tts` mới.",
      suggestions: [
        "Tải bản mới nhất local_voice_server_v1_5.py (đã tích hợp sẵn bản vá tương thích mọi phiên bản transformers).",
        "Tắt cửa sổ cmd cũ và chạy lại lệnh: python local_voice_server_v1_5.py.",
      ],
      quickActions: [
        { kind: "download_local_server", label: "Tải local_voice_server_v1_5.py", primary: true },
        { kind: "navigate_settings", label: "Mở hướng dẫn Cài Đặt API", targetTab: "settings" },
      ],
      technicalDetail: detail,
    };
  }

  if (lowerDetail.includes("libtorchcodec") || lowerDetail.includes("ffmpeg") || lowerDetail.includes("file mau sang wav")) {
    return {
      severity: "error",
      code: "AUDIO_DECODE_OR_FFMPEG",
      title: "Máy Local không giải mã được tệp giọng mẫu",
      cause: detail || "Thiếu FFmpeg trong PATH của Windows hoặc đang chạy bản server cũ chưa vá lỗi `libtorchcodec`.",
      suggestions: [
        "Tải và chạy bản mới nhất local_voice_server_v1_5.py (tự động đọc WAV bằng soundfile không cần libtorchcodec).",
        "Nếu mẫu giọng là .mp3/.webm, đảm bảo lệnh `ffmpeg -version` chạy được trong cmd (nếu chưa, hãy tải lên tệp mẫu dạng .wav ở tab Quản Lý Hồ Sơ Giọng).",
      ],
      quickActions: [
        { kind: "download_local_server", label: "Tải local_voice_server_v1_5.py", primary: true },
        { kind: "navigate_profiles", label: "Kiểm tra mẫu giọng", targetTab: "profiles" },
      ],
      technicalDetail: detail,
    };
  }

  if (reason === "network_error" || (reason !== "server_error" && health && !health.reachable)) {
    return {
      severity: "error",
      code: "LOCAL_SERVER_UNREACHABLE",
      title: "Mất kết nối với máy chủ AI Local (cổng 8765)",
      cause:
        "Trình duyệt không nhận được phản hồi từ http://127.0.0.1:8765. Có thể cửa sổ cmd đã bị đóng, Python bị thoát do thiếu RAM, hoặc trình duyệt đang chặn truy cập mạng nội bộ.",
      suggestions: [
        "Kiểm tra xem cửa sổ cmd đang chạy `python local_voice_server_v1_5.py` có còn mở và không báo lỗi đỏ hay không.",
        "Nếu vừa tải bản mới, hãy tắt cửa sổ cmd cũ rồi chạy lại `python local_voice_server_v1_5.py`.",
        "Trên Chrome/Edge, bấm biểu tượng khóa/cài đặt bên trái thanh địa chỉ → cho phép quyền 'Truy cập mạng cục bộ' (Local network access) nếu có.",
      ],
      quickActions: [
        { kind: "run_self_check", label: "Kiểm tra lại kết nối", primary: true },
        { kind: "download_local_server", label: "Tải local_voice_server_v1_5.py" },
        { kind: "navigate_settings", label: "Mở Cài Đặt API", targetTab: "settings" },
      ],
      technicalDetail: health?.error || detail || "Network/CORS/Private Network failure",
    };
  }

  return {
    severity: "error",
    code:
      reason === "empty_audio"
        ? "LOCAL_EMPTY_AUDIO"
        : reason === "server_error"
          ? "LOCAL_SERVER_REPORTED_ERROR"
          : "LOCAL_SYNTHESIS_ERROR",
    title:
      reason === "empty_audio"
        ? "Máy chủ Local không xuất ra dữ liệu âm thanh hợp lệ"
        : reason === "server_error"
          ? "Máy chủ Local báo lỗi (đã dừng ngay lập tức)"
          : "Máy chủ Local gặp lỗi khi tổng hợp giọng nói",
    cause: detail || `Máy chủ Local trả về lỗi${httpStatus ? ` (HTTP ${httpStatus})` : ""} trong quá trình tạo file WAV.`,
    suggestions: [
      ...(outdated
        ? [`Cập nhật bản mới nhất local_voice_server_v1_5.py (hiện tại là v${health?.version || "cũ"}).`]
        : []),
      "Kiểm tra mẫu giọng đầu vào: nên rõ tiếng, dài từ 8–20 giây, ít tạp âm nền.",
      "Thử kiểm tra với 1 câu tiếng Việt ngắn có dấu chấm cuối câu, ví dụ: 'Xin chào, hôm nay bạn thấy thế nào?'.",
    ],
    quickActions: [
      ...(outdated ? [{ kind: "download_local_server" as const, label: "Tải local_voice_server_v1_5.py", primary: true }] : []),
      { kind: "retry", label: "Thử lại", primary: !outdated },
      { kind: "run_self_check", label: "Kiểm tra hệ thống" },
    ],
    technicalDetail: [httpStatus ? `HTTP ${httpStatus}` : "", detail].filter(Boolean).join(" · ") || undefined,
  };
}

export async function runSystemSelfCheck(params: {
  localUrl: string;
  selectedProfile: VoiceProfile | null;
  apiKey: string;
  text: string;
}): Promise<SystemCheckItem[]> {
  const { localUrl, selectedProfile, apiKey, text } = params;
  const items: SystemCheckItem[] = [];

  // 1. Check Express Backend & Gemini readiness
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4000);
    const res = await fetch("/api/health", { method: "GET", signal: controller.signal });
    window.clearTimeout(timer);
    const ct = res.headers.get("content-type") || "";
    if (res.ok && ct.includes("application/json")) {
      const data = await res.json();
      const isVercelBackend = data?.server === "vercel";
      if (data?.geminiConfigured) {
        items.push({
          id: "backend",
          label: "Máy chủ Backend & Gemini API",
          status: "ok",
          summary: isVercelBackend
            ? "Đang hoạt động trên Vercel Serverless và đã gắn sẵn khóa Gemini API."
            : "Đang hoạt động và đã gắn sẵn khóa Gemini API.",
        });
      } else {
        items.push({
          id: "backend",
          label: "Máy chủ Backend & Gemini API",
          status: "warning",
          summary: isVercelBackend
            ? "Backend Vercel đã hoạt động nhưng chưa gắn biến GEMINI_API_KEY."
            : "Máy chủ backend hoạt động nhưng chưa có biến GEMINI_API_KEY.",
          fixHint: isVercelBackend
            ? "Mở dự án trên Vercel → Settings → Environment Variables → thêm GEMINI_API_KEY (lấy tại aistudio.google.com/apikey) rồi bấm Redeploy."
            : "Kiểm tra Settings → Secrets để gắn khóa Gemini API.",
        });
      }
    } else {
      const host = window.location.hostname;
      items.push({
        id: "backend",
        label: "Máy chủ Backend & Gemini API",
        status: "error",
        summary: `Trang hiện tại (${host}) là bản web tĩnh, không có máy chủ backend /api.`,
        fixHint:
          "Tính năng 'Tối ưu bằng Gemini' và 'Gemini TTS' cần chạy trên bản đầy đủ (AI Studio Preview / Cloud Run). Tại đây bạn vẫn dùng được giọng [Offline] Local AI.",
      });
    }
  } catch {
    items.push({
      id: "backend",
      label: "Máy chủ Backend & Gemini API",
      status: "error",
      summary: "Không thể kết nối tới /api/health của máy chủ web.",
      fixHint: "Tải lại trang hoặc mở bản đầy đủ có máy chủ Express.",
    });
  }

  // 2. Check Local AI Server
  const localHealth = await probeLocalServerHealth(localUrl, 4500);
  if (!localHealth.reachable) {
    items.push({
      id: "local_server",
      label: "Máy chủ Local AI (Offline)",
      status: selectedProfile?.engine === "local" ? "error" : "warning",
      summary: `Chưa kết nối được tới ${localUrl} (${localHealth.error || "chưa khởi chạy"}).`,
      fixHint: "Mở cmd trong thư mục chứa file server và chạy: python local_voice_server_v1_5.py.",
      quickAction: { kind: "download_local_server", label: "Tải v1.5 mới", primary: true },
    });
  } else if (isVersionOutdated(localHealth.version)) {
    items.push({
      id: "local_server",
      label: "Máy chủ Local AI (Offline)",
      status: "warning",
      summary: `Đã kết nối (${localHealth.device || "CPU"}) nhưng đang chạy bản cũ v${localHealth.version || "< 1.5.2"}.`,
      fixHint: "Tải lại bản mới nhất local_voice_server_v1_5.py để bật nạp sẵn (warm-up) XTTS-v2, cache .pt và tăng tốc CPU.",
      quickAction: { kind: "download_local_server", label: "Tải v1.5 mới ngay", primary: true },
    });
  } else {
    const isCpu = (localHealth.device || "CPU").toUpperCase() === "CPU";
    const ffmpegWarn = localHealth.ffmpegAvailable === false;
    items.push({
      id: "local_server",
      label: "Máy chủ Local AI (Offline)",
      status: ffmpegWarn ? "warning" : "ok",
      summary: `Sẵn sàng · v${localHealth.version} · Thiết bị: ${localHealth.device || "CPU"}${localHealth.busy ? " (đang bận xử lý)" : ""}.`,
      fixHint: ffmpegWarn
        ? "Chưa phát hiện FFmpeg trong PATH — chỉ đọc được mẫu giọng định dạng .wav."
        : isCpu
          ? "Đang chạy trên CPU: hệ thống tự chia đoạn ≤90 ký tự và chờ tối đa 300 giây/đoạn để chạy mượt mà."
          : undefined,
    });
  }

  // 3. Check selected voice profile
  if (!selectedProfile) {
    items.push({
      id: "profile",
      label: "Hồ sơ giọng đọc đang chọn",
      status: "error",
      summary: "Chưa chọn hoặc chưa có hồ sơ giọng nào.",
      fixHint: "Vào tab Quản Lý Hồ Sơ Giọng để tạo hoặc chọn một giọng đọc.",
      quickAction: { kind: "navigate_profiles", label: "Mở Hồ Sơ Giọng", targetTab: "profiles" },
    });
  } else if (selectedProfile.engine === "local") {
    const sampleKey = selectedProfile.localSampleKey || selectedProfile.voiceId;
    const sampleList = await getLocalAudioSamples(sampleKey);
    if (sampleList.length === 0) {
      items.push({
        id: "profile",
        label: `Mẫu giọng Offline (${selectedProfile.name})`,
        status: "error",
        summary: "Không tìm thấy tệp âm thanh mẫu trong trình duyệt (IndexedDB).",
        fixHint: "Hãy thu âm hoặc tải lại 3–5 mẫu giọng cho hồ sơ này trong tab Quản Lý Hồ Sơ Giọng.",
        quickAction: { kind: "navigate_profiles", label: "Tạo lại mẫu giọng", targetTab: "profiles" },
      });
    } else {
      const totalKb = Math.max(
        1,
        Math.round(sampleList.reduce((sum, item) => sum + item.blob.size, 0) / 1024)
      );
      items.push({
        id: "profile",
        label: `Mẫu giọng Offline (${selectedProfile.name})`,
        status: sampleList.length === 1 ? "warning" : "ok",
        summary: `Đã lưu ${sampleList.length} tệp mẫu (${totalKb} KB).`,
        fixHint:
          sampleList.length === 1
            ? "Mới có 1 mẫu giọng nên độ giống còn hạn chế. Khuyên tạo hồ sơ mới với 3–5 đoạn thu đa ngữ điệu (bật Micro Studio) để giống giọng thật hơn nhiều."
            : undefined,
        quickAction:
          sampleList.length === 1
            ? { kind: "navigate_profiles", label: "Huấn luyện đa mẫu", targetTab: "profiles" }
            : undefined,
      });
    }
  } else if (selectedProfile.engine === "elevenlabs") {
    items.push({
      id: "profile",
      label: `Giọng ElevenLabs (${selectedProfile.name})`,
      status: apiKey.trim() ? "ok" : "error",
      summary: apiKey.trim()
        ? `Voice ID: ${selectedProfile.voiceId} · Đã lưu API Key.`
        : "Chưa nhập ElevenLabs API Key trong tab Cài Đặt API.",
      fixHint: apiKey.trim() ? undefined : "Nhập ElevenLabs API Key hoặc chuyển sang giọng Local AI / Gemini.",
      quickAction: apiKey.trim()
        ? undefined
        : { kind: "navigate_settings", label: "Mở Cài Đặt API", targetTab: "settings" },
    });
  } else {
    items.push({
      id: "profile",
      label: `Giọng Gemini TTS (${selectedProfile.name})`,
      status: "ok",
      summary: `Động cơ tích hợp sẵn (${selectedProfile.voiceId}) — không cần cài Python hay ElevenLabs.`,
    });
  }

  // 4. Check script readiness
  const trimmed = text.trim();
  if (!trimmed) {
    items.push({
      id: "script",
      label: "Kịch bản đọc hiện tại",
      status: "warning",
      summary: "Ô kịch bản đang trống.",
      fixHint: "Nhập nội dung tiếng Việt hoặc bấm 'Điền đoạn mẫu' để thử ngay.",
    });
  } else {
    const missingPunct = !/[.!?…]$/.test(trimmed);
    const tooLongForCpu =
      selectedProfile?.engine === "local" &&
      (!localHealth.device || localHealth.device.toUpperCase() === "CPU") &&
      trimmed.length > 200;

    if (missingPunct && selectedProfile?.engine === "local") {
      items.push({
        id: "script",
        label: "Kịch bản đọc hiện tại",
        status: "warning",
        summary: `${trimmed.length} ký tự — thiếu dấu chấm/hỏi ở cuối câu.`,
        fixHint: "Với viXTTS Offline, thêm dấu chấm (.) hoặc (?) ở cuối giúp AI ngắt giọng chuẩn và không bị treo lâu.",
        quickAction: { kind: "add_punctuation", label: "Thêm dấu câu ngay" },
      });
    } else if (tooLongForCpu) {
      items.push({
        id: "script",
        label: "Kịch bản đọc hiện tại",
        status: "warning",
        summary: `${trimmed.length} ký tự — hơi dài khi tổng hợp bằng CPU.`,
        fixHint: "Trên CPU, mỗi đoạn ~120–150 ký tự mất khoảng 20–35 giây. Bạn nên chia nhỏ hoặc thử 1 câu trước.",
        quickAction: { kind: "shorten_script", label: "Thử 1 câu ngắn" },
      });
    } else {
      items.push({
        id: "script",
        label: "Kịch bản đọc hiện tại",
        status: "ok",
        summary: `Sẵn sàng (${trimmed.length} ký tự, dấu câu hợp lệ).`,
      });
    }
  }

  return items;
}
