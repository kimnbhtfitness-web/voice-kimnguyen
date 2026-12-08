import { useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Info,
  Loader2,
  RefreshCw,
  Stethoscope,
  Wrench,
  X,
} from "lucide-react";
import {
  DiagnosticQuickAction,
  DiagnosticReport,
  SystemCheckItem,
} from "../lib/diagnostics";

interface DiagnosticErrorCardProps {
  report: DiagnosticReport;
  onQuickAction: (action: DiagnosticQuickAction) => void;
  onDismiss: () => void;
}

export function DiagnosticErrorCard({
  report,
  onQuickAction,
  onDismiss,
}: DiagnosticErrorCardProps) {
  const [showTech, setShowTech] = useState(false);

  const toneClasses =
    report.severity === "error"
      ? "bg-red-950/30 border-red-500/30"
      : report.severity === "warning"
        ? "bg-amber-950/25 border-amber-500/30"
        : "bg-[#12151C] border-white/[0.12]";

  const titleClasses =
    report.severity === "error"
      ? "text-red-200"
      : report.severity === "warning"
        ? "text-amber-200"
        : "text-[#F1F3F5]";

  const Icon =
    report.severity === "error"
      ? AlertCircle
      : report.severity === "warning"
        ? AlertTriangle
        : Info;

  const iconColor =
    report.severity === "error"
      ? "text-red-400"
      : report.severity === "warning"
        ? "text-amber-400"
        : "text-[#949CA9]";

  return (
    <div
      role="alert"
      className={`rounded-xl border p-4 sm:p-5 flex flex-col gap-3.5 ${toneClasses}`}
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <Icon className={`w-4 h-4 shrink-0 mt-0.5 ${iconColor}`} />
          <div className="min-w-0">
            <h3 className={`text-sm font-semibold leading-snug ${titleClasses}`}>
              {report.title}
            </h3>
            <p className="text-xs text-[#D4D8E0]/90 mt-1 leading-relaxed">
              <span className="font-semibold text-[#F1F3F5]">Nguyên nhân: </span>
              {report.cause}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onDismiss}
          aria-label="Đóng thông báo lỗi"
          className="p-1 rounded-md text-[#949CA9] hover:text-[#F1F3F5] hover:bg-white/[0.06] transition-colors shrink-0 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Actionable repair steps */}
      {report.suggestions.length > 0 && (
        <div className="rounded-lg bg-[#0B0D11]/70 border border-white/[0.06] px-3.5 py-3 flex flex-col gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-400">
            <Wrench className="w-3.5 h-3.5" />
            <span>Đề xuất khắc phục & sửa chữa</span>
          </div>
          <ol className="list-decimal list-inside space-y-1.5 text-xs text-[#C8CDD6] leading-relaxed">
            {report.suggestions.map((step, idx) => (
              <li key={idx}>{step}</li>
            ))}
          </ol>
        </div>
      )}

      {/* One-click quick actions */}
      {report.quickActions.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          {report.quickActions.map((action, idx) => (
            <button
              key={`${action.kind}-${idx}`}
              type="button"
              onClick={() => onQuickAction(action)}
              className={`h-8 px-3 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                action.primary
                  ? "bg-amber-500 hover:bg-amber-400 text-[#0B0D11]"
                  : "bg-white/[0.07] hover:bg-white/[0.13] border border-white/[0.1] text-[#F1F3F5]"
              }`}
            >
              {action.label}
            </button>
          ))}
        </div>
      )}

      {/* Optional collapsible technical details */}
      {report.technicalDetail && (
        <div className="pt-1 border-t border-white/[0.06]">
          <button
            type="button"
            onClick={() => setShowTech((prev) => !prev)}
            className="inline-flex items-center gap-1 text-[11px] text-[#858E9E] hover:text-[#C8CDD6] transition-colors cursor-pointer"
          >
            {showTech ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
            <span>{showTech ? "Ẩn chi tiết kỹ thuật" : "Xem chi tiết kỹ thuật"}</span>
          </button>
          {showTech && (
            <pre className="mt-2 p-2.5 rounded-lg bg-[#0B0D11] border border-white/[0.06] text-[11px] font-mono text-[#949CA9] whitespace-pre-wrap break-all">
              [{report.code}] {report.technicalDetail}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

interface SystemSelfCheckPanelProps {
  items: SystemCheckItem[];
  isRunning: boolean;
  onRerun: () => void;
  onQuickAction: (action: DiagnosticQuickAction) => void;
  onClose: () => void;
}

export function SystemSelfCheckPanel({
  items,
  isRunning,
  onRerun,
  onQuickAction,
  onClose,
}: SystemSelfCheckPanelProps) {
  const errorCount = items.filter((i) => i.status === "error").length;
  const warnCount = items.filter((i) => i.status === "warning").length;

  return (
    <div className="rounded-xl bg-[#12151C] border border-white/[0.1] p-4 sm:p-5 flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Stethoscope className="w-4 h-4 text-amber-400" />
          <h3 className="text-sm font-semibold text-[#F1F3F5]">
            Chẩn đoán hệ thống làm việc
          </h3>
          {!isRunning && items.length > 0 && (
            <span className="text-xs font-mono text-[#949CA9]">
              ·{" "}
              {errorCount > 0
                ? `${errorCount} lỗi cần sửa`
                : warnCount > 0
                  ? `${warnCount} lưu ý`
                  : "Tất cả sẵn sàng"}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onRerun}
            disabled={isRunning}
            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.11] disabled:opacity-45 text-xs font-medium text-[#D4D8E0] transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-amber-400 ${isRunning ? "animate-spin" : ""}`} />
            <span>Quét lại</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng bảng chẩn đoán"
            className="p-1.5 rounded-lg text-[#949CA9] hover:text-[#F1F3F5] hover:bg-white/[0.06] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {isRunning && items.length === 0 ? (
        <div className="py-5 flex items-center justify-center gap-2 text-xs text-[#949CA9]">
          <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
          <span>Đang kiểm tra máy chủ Gemini, Local AI, mẫu giọng và kịch bản...</span>
        </div>
      ) : (
        <div className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
          {items.map((item) => {
            const StatusIcon =
              item.status === "ok"
                ? CheckCircle2
                : item.status === "warning"
                  ? AlertTriangle
                  : AlertCircle;
            const statusColor =
              item.status === "ok"
                ? "text-emerald-400"
                : item.status === "warning"
                  ? "text-amber-400"
                  : "text-red-400";

            return (
              <div
                key={item.id}
                className="py-3 flex flex-col sm:flex-row sm:items-start justify-between gap-3"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <StatusIcon className={`w-4 h-4 shrink-0 mt-0.5 ${statusColor}`} />
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[#F1F3F5]">{item.label}</p>
                    <p className="text-xs text-[#C8CDD6] mt-0.5 leading-snug">{item.summary}</p>
                    {item.fixHint && (
                      <p className="text-[11px] text-[#949CA9] mt-1 leading-relaxed">
                        Cách xử lý: {item.fixHint}
                      </p>
                    )}
                  </div>
                </div>

                {item.quickAction && (
                  <button
                    type="button"
                    onClick={() => onQuickAction(item.quickAction!)}
                    className={`h-8 px-3 rounded-lg text-xs font-semibold shrink-0 self-start transition-colors cursor-pointer ${
                      item.quickAction.primary
                        ? "bg-amber-500 hover:bg-amber-400 text-[#0B0D11]"
                        : "bg-white/[0.07] hover:bg-white/[0.13] border border-white/[0.1] text-[#F1F3F5]"
                    }`}
                  >
                    {item.quickAction.label}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
