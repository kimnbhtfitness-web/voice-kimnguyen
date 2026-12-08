import { FormEvent, useMemo, useState } from "react";
import {
  AlertCircle,
  Check,
  Copy,
  DownloadCloud,
  Loader2,
  Mic,
  Pencil,
  Plus,
  Search,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import { TabId, VoiceProfile } from "../types";
import { VoiceClonePanel } from "./VoiceClonePanel";

interface VoiceProfilesTabProps {
  profiles: VoiceProfile[];
  selectedProfileId: string;
  apiKey: string;
  localServerUrl: string;
  isLocalServerConnected: boolean;
  onAddProfile: (profile: Omit<VoiceProfile, "id" | "createdAt">, selectImmediately?: boolean) => string;
  onUpdateProfile: (id: string, updates: Omit<VoiceProfile, "id" | "createdAt">) => void;
  onDeleteProfile: (id: string) => void;
  onImportProfiles: (incoming: Omit<VoiceProfile, "id" | "createdAt">[]) => number;
  onUseProfile: (id: string) => void;
  onNavigateTab: (tab: TabId) => void;
}

export function VoiceProfilesTab({
  profiles,
  selectedProfileId,
  apiKey,
  localServerUrl,
  isLocalServerConnected,
  onAddProfile,
  onUpdateProfile,
  onDeleteProfile,
  onImportProfiles,
  onUseProfile,
  onNavigateTab,
}: VoiceProfilesTabProps) {
  const [panelMode, setPanelMode] = useState<"clone" | "manual">("clone");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [voiceId, setVoiceId] = useState("");
  const [styleNote, setStyleNote] = useState("");

  const [searchQuery, setSearchQuery] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);

  const [feedback, setFeedback] = useState<{
    type: "error" | "success";
    message: string;
    actionTab?: TabId;
    actionLabel?: string;
  } | null>(null);

  const filteredProfiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return profiles;
    return profiles.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.voiceId.toLowerCase().includes(q) ||
        p.styleNote.toLowerCase().includes(q)
    );
  }, [profiles, searchQuery]);

  const resetForm = () => {
    setEditingId(null);
    setName("");
    setVoiceId("");
    setStyleNote("");
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    const cleanVoiceId = voiceId.trim();
    const cleanStyleNote = styleNote.trim();

    if (!cleanName) {
      setFeedback({ type: "error", message: "Vui lòng nhập tên gợi nhớ cho hồ sơ giọng." });
      return;
    }

    if (!cleanVoiceId || !/^[a-zA-Z0-9_-]{4,64}$/.test(cleanVoiceId)) {
      setFeedback({
        type: "error",
        message: "Voice ID không đúng định dạng (chỉ gồm chữ cái, số, gạch dưới hoặc gạch nối, từ 4–64 ký tự).",
      });
      return;
    }

    if (editingId) {
      onUpdateProfile(editingId, {
        name: cleanName,
        voiceId: cleanVoiceId,
        styleNote: cleanStyleNote,
      });
      setFeedback({
        type: "success",
        message: `Đã cập nhật hồ sơ “${cleanName}” và lưu vào trình duyệt.`,
      });
      resetForm();
    } else {
      onAddProfile({
        name: cleanName,
        voiceId: cleanVoiceId,
        styleNote: cleanStyleNote,
      });
      setFeedback({
        type: "success",
        message: `Đã thêm hồ sơ giọng “${cleanName}” và lưu tự động.`,
      });
      resetForm();
    }
  };

  const startEdit = (profile: VoiceProfile) => {
    setPanelMode("manual");
    setEditingId(profile.id);
    setName(profile.name);
    setVoiceId(profile.voiceId);
    setStyleNote(profile.styleNote);
    setConfirmDeleteId(null);
    setFeedback(null);
  };

  const handleCopyVoiceId = async (id: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
    } catch {
      // Clipboard may be restricted in some frames
    }
  };

  const handleSyncFromElevenLabs = async () => {
    if (!apiKey.trim()) {
      setFeedback({
        type: "error",
        message: "Cần nhập ElevenLabs API Key trước khi đồng bộ danh sách giọng từ tài khoản.",
        actionTab: "settings",
        actionLabel: "Mở Cài Đặt API",
      });
      return;
    }

    setIsSyncing(true);
    setFeedback(null);

    try {
      const response = await fetch("/api/elevenlabs/voices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey: apiKey.trim() }),
      });

      const data = await response.json();
      if (!response.ok) {
        setFeedback({
          type: "error",
          message: data?.error || "Không thể đồng bộ giọng từ ElevenLabs.",
          actionTab: data?.code === "INVALID_API_KEY" ? "settings" : undefined,
          actionLabel: data?.code === "INVALID_API_KEY" ? "Kiểm tra API Key" : undefined,
        });
        return;
      }

      const incoming = Array.isArray(data?.voices) ? data.voices : [];
      if (incoming.length === 0) {
        setFeedback({
          type: "error",
          message: "Không tìm thấy giọng đọc nào trong tài khoản ElevenLabs hiện tại.",
        });
        return;
      }

      const addedCount = onImportProfiles(incoming);
      setFeedback({
        type: "success",
        message:
          addedCount > 0
            ? `Đã đồng bộ thêm ${addedCount} hồ sơ giọng mới từ tài khoản ElevenLabs.`
            : "Tất cả giọng trong tài khoản ElevenLabs đã có sẵn trong danh sách của bạn.",
      });
    } catch {
      setFeedback({
        type: "error",
        message: "Lỗi mạng khi đồng bộ danh sách giọng từ ElevenLabs.",
      });
    } finally {
      setIsSyncing(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[420px_1fr] gap-8 items-start">
      {/* Left: In-App Voice Cloning OR Manual Voice ID Form */}
      <section className="bg-[#12151C] border border-white/[0.08] rounded-xl p-5 flex flex-col gap-5">
        {/* Segmented mode switcher */}
        <div
          role="tablist"
          aria-label="Chế độ thêm giọng"
          className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#0B0D11] border border-white/[0.08]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={panelMode === "clone"}
            onClick={() => {
              setPanelMode("clone");
              if (editingId) resetForm();
            }}
            className={`h-9 px-3 rounded-md text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
              panelMode === "clone"
                ? "bg-amber-500 text-[#0B0D11]"
                : "text-[#949CA9] hover:text-[#F1F3F5]"
            }`}
          >
            <Mic className="w-3.5 h-3.5" />
            <span>Nhân bản giọng AI</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={panelMode === "manual"}
            onClick={() => setPanelMode("manual")}
            className={`h-9 px-3 rounded-md text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
              panelMode === "manual"
                ? "bg-amber-500 text-[#0B0D11]"
                : "text-[#949CA9] hover:text-[#F1F3F5]"
            }`}
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{editingId ? "Đang sửa hồ sơ" : "Nhập Voice ID"}</span>
          </button>
        </div>

        {panelMode === "clone" ? (
          <VoiceClonePanel
            apiKey={apiKey}
            localServerUrl={localServerUrl}
            isLocalServerConnected={isLocalServerConnected}
            onVoiceCloned={(profile) => onAddProfile(profile, true)}
            onUseProfile={onUseProfile}
            onNavigateTab={onNavigateTab}
          />
        ) : (
          <>
            <div>
              <h1 className="text-lg font-semibold text-[#F1F3F5]">
                {editingId ? "Chỉnh sửa hồ sơ giọng" : "Thêm hồ sơ giọng thủ công"}
              </h1>
              <p className="text-xs text-[#949CA9] mt-1 leading-relaxed">
                Lưu sẵn Voice ID từ ElevenLabs cùng ghi chú phong cách để chuyển đổi nhanh khi thu âm.
              </p>
            </div>

            <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="profile-name" className="text-xs font-medium text-[#D4D8E0]">
              Tên gợi nhớ
            </label>
            <input
              id="profile-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="VD: Giọng chính - Năng lượng"
              maxLength={80}
              className="h-11 px-3.5 rounded-lg bg-[#0B0D11] border border-white/[0.12] focus:border-amber-500 focus:outline-none text-sm text-[#F1F3F5] placeholder:text-[#5B6373]"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="profile-voice-id" className="text-xs font-medium text-[#D4D8E0]">
              ElevenLabs Voice ID
            </label>
            <input
              id="profile-voice-id"
              type="text"
              value={voiceId}
              onChange={(e) => setVoiceId(e.target.value)}
              placeholder="VD: 21m00Tcm4TlvDq8ikWAM"
              maxLength={64}
              className="h-11 px-3.5 rounded-lg bg-[#0B0D11] border border-white/[0.12] focus:border-amber-500 focus:outline-none text-sm font-mono text-[#F1F3F5] placeholder:text-[#5B6373]"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="profile-style-note" className="text-xs font-medium text-[#D4D8E0]">
              Ghi chú phong cách
            </label>
            <textarea
              id="profile-style-note"
              value={styleNote}
              onChange={(e) => setStyleNote(e.target.value)}
              placeholder="VD: Nhịp đọc nhanh vừa phải, giọng ấm, nhấn mạnh từ khóa cho video review"
              rows={3}
              maxLength={240}
              className="px-3.5 py-2.5 rounded-lg bg-[#0B0D11] border border-white/[0.12] focus:border-amber-500 focus:outline-none text-sm text-[#F1F3F5] placeholder:text-[#5B6373] resize-none leading-relaxed"
            />
          </div>

          <div className="flex items-center gap-2.5 pt-1">
            <button
              type="submit"
              className="flex-1 h-11 px-4 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0B0D11] text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
            >
              {editingId ? <Check className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
              <span>{editingId ? "Cập nhật hồ sơ" : "Lưu hồ sơ giọng"}</span>
            </button>

            {editingId && (
              <button
                type="button"
                onClick={resetForm}
                className="h-11 px-3.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] border border-white/[0.1] text-sm text-[#D4D8E0] inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
              >
                <X className="w-4 h-4" />
                <span>Hủy</span>
              </button>
            )}
          </div>
            </form>
          </>
        )}

        <hr className="border-white/[0.06]" />

        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={handleSyncFromElevenLabs}
            disabled={isSyncing}
            className="w-full h-10 px-4 rounded-lg bg-white/[0.04] hover:bg-white/[0.09] disabled:opacity-50 border border-white/[0.1] text-xs font-medium text-[#D4D8E0] inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            {isSyncing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
            ) : (
              <DownloadCloud className="w-3.5 h-3.5 text-amber-400" />
            )}
            <span>
              {isSyncing ? "Đang tải giọng từ ElevenLabs..." : "Đồng bộ giọng từ tài khoản ElevenLabs"}
            </span>
          </button>
          <p className="text-[11px] text-[#788191] leading-relaxed">
            Toàn bộ danh sách hồ sơ giọng được lưu tự động trong bộ nhớ cục bộ (localStorage) của trình duyệt này.
          </p>
        </div>
      </section>

      {/* Right: Saved Profiles Directory */}
      <section className="flex flex-col gap-4 min-w-0">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-[#F1F3F5]">
              Danh sách hồ sơ đã lưu
            </h2>
            <p className="text-xs text-[#949CA9] mt-0.5 font-mono tabular-nums">
              {profiles.length} hồ sơ giọng · Tự động lưu trên trình duyệt
            </p>
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-[#788191] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Tìm tên hoặc Voice ID..."
              className="w-full h-10 pl-9 pr-3 rounded-lg bg-[#12151C] border border-white/[0.08] focus:border-amber-500/60 focus:outline-none text-xs text-[#F1F3F5] placeholder:text-[#5B6373]"
            />
          </div>
        </div>

        {feedback && (
          <div
            role="status"
            className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-xl border text-sm ${
              feedback.type === "error"
                ? "bg-red-950/35 border-red-500/30 text-red-200"
                : "bg-emerald-950/30 border-emerald-500/25 text-emerald-200"
            }`}
          >
            <div className="flex items-start gap-2.5">
              {feedback.type === "error" ? (
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              ) : (
                <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              )}
              <span>{feedback.message}</span>
            </div>
            {feedback.actionTab && feedback.actionLabel && (
              <button
                type="button"
                onClick={() => onNavigateTab(feedback.actionTab!)}
                className="text-xs font-semibold text-amber-400 hover:text-amber-300 underline underline-offset-4 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {feedback.actionLabel}
              </button>
            )}
          </div>
        )}

        {filteredProfiles.length === 0 ? (
          <div className="bg-[#12151C] border border-dashed border-white/[0.1] rounded-xl px-6 py-12 text-center">
            <p className="text-sm font-medium text-[#C8CDD6]">
              {searchQuery.trim()
                ? "Không tìm thấy hồ sơ giọng nào khớp với từ khóa."
                : "Danh sách hồ sơ giọng đang trống."}
            </p>
            <p className="text-xs text-[#788191] mt-1">
              {searchQuery.trim()
                ? "Thử xóa từ khóa tìm kiếm để xem toàn bộ danh sách."
                : "Điền biểu mẫu bên trái để lưu Voice ID đầu tiên của bạn."}
            </p>
          </div>
        ) : (
          <div className="bg-[#12151C] border border-white/[0.08] rounded-xl divide-y divide-white/[0.06] overflow-hidden">
            {filteredProfiles.map((profile) => {
              const isSelected = profile.id === selectedProfileId;
              const isEditing = profile.id === editingId;
              const isConfirmingDelete = confirmDeleteId === profile.id;

              return (
                <div
                  key={profile.id}
                  className={`p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-colors ${
                    isEditing ? "bg-amber-500/[0.06]" : "hover:bg-white/[0.02]"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                      <h3 className="text-sm font-semibold text-[#F1F3F5] truncate">
                        {profile.name}
                      </h3>
                      {isSelected && (
                        <span className="text-xs font-medium text-amber-400">
                          · Đang chọn ở TTS
                        </span>
                      )}
                    </div>

                    <div className="mt-1.5 flex items-center gap-2 text-xs text-[#949CA9]">
                      {profile.engine === "local" ? (
                        <span className="font-mono text-[#C8CDD6] truncate">
                          Local AI (Offline) · {profile.localSampleName || "Mẫu lưu cục bộ"}
                        </span>
                      ) : profile.engine === "gemini" ? (
                        <span className="font-mono text-[#C8CDD6] truncate">
                          Gemini TTS (Sẵn dùng ngay) · Giọng {profile.voiceId}
                        </span>
                      ) : (
                        <>
                          <span className="font-mono text-[#C8CDD6] truncate">
                            {profile.voiceId}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleCopyVoiceId(profile.id, profile.voiceId)}
                            title="Sao chép Voice ID"
                            className="text-[#788191] hover:text-[#F1F3F5] transition-colors cursor-pointer"
                          >
                            {copiedId === profile.id ? (
                              <Check className="w-3.5 h-3.5 text-emerald-400" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </>
                      )}
                    </div>

                    {profile.styleNote && (
                      <p className="mt-1.5 text-xs text-[#858E9E] leading-relaxed">
                        {profile.styleNote}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {isConfirmingDelete ? (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            onDeleteProfile(profile.id);
                            setConfirmDeleteId(null);
                            if (editingId === profile.id) resetForm();
                            setFeedback({
                              type: "success",
                              message: `Đã xóa hồ sơ “${profile.name}”.`,
                            });
                          }}
                          className="h-9 px-3 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
                        >
                          Xác nhận xóa
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="h-9 px-3 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-[#D4D8E0] text-xs font-medium transition-colors whitespace-nowrap cursor-pointer"
                        >
                          Hủy
                        </button>
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => onUseProfile(profile.id)}
                          className="h-9 px-3.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-xs font-medium text-[#F1F3F5] inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
                        >
                          <Volume2 className="w-3.5 h-3.5 text-amber-400" />
                          <span>Dùng ngay</span>
                        </button>
                        {profile.engine !== "local" && profile.engine !== "gemini" && (
                          <button
                            type="button"
                            onClick={() => startEdit(profile)}
                            aria-label={`Sửa hồ sơ ${profile.name}`}
                            title="Chỉnh sửa"
                            className="w-9 h-9 rounded-lg border border-white/[0.08] bg-white/[0.03] hover:bg-white/[0.09] text-[#C8CDD6] hover:text-white flex items-center justify-center transition-colors cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(profile.id)}
                          aria-label={`Xóa hồ sơ ${profile.name}`}
                          title="Xóa hồ sơ"
                          className="w-9 h-9 rounded-lg border border-white/[0.08] bg-white/[0.03] hover:bg-red-950/50 hover:border-red-500/30 text-[#949CA9] hover:text-red-300 flex items-center justify-center transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
