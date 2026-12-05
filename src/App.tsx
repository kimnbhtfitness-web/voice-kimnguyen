import { useCallback, useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import {
  ElevenLabsConnection,
  LocalServerConfig,
  LocalServerConnection,
  RecordingItem,
  TabId,
  VoiceProfile,
} from "./types";
import {
  loadElevenLabsApiKey,
  loadLocalServerConfig,
  loadVoiceProfiles,
  normalizeLocalServerUrl,
  saveElevenLabsApiKey,
  saveLocalServerConfig,
  saveVoiceProfiles,
} from "./lib/storage";
import { deleteLocalAudioSample } from "./lib/localAudioDb";
import { TtsWorkspace } from "./components/TtsWorkspace";
import { VoiceProfilesTab } from "./components/VoiceProfilesTab";
import { ApiSettingsTab } from "./components/ApiSettingsTab";

const NAV_TABS: { id: TabId; label: string }[] = [
  { id: "tts", label: "Tạo Giọng Nói (TTS)" },
  { id: "profiles", label: "Quản Lý Hồ Sơ Giọng" },
  { id: "settings", label: "Cài Đặt API" },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>("tts");
  const [profiles, setProfiles] = useState<VoiceProfile[]>(() => loadVoiceProfiles());
  const [selectedProfileId, setSelectedProfileId] = useState<string>(() => {
    const initial = loadVoiceProfiles();
    return initial[0]?.id || "";
  });

  const [apiKey, setApiKey] = useState<string>(() => loadElevenLabsApiKey());
  const [connection, setConnection] = useState<ElevenLabsConnection>({
    status: "idle",
  });

  const [localConfig, setLocalConfig] = useState<LocalServerConfig>(() => loadLocalServerConfig());
  const [localConnection, setLocalConnection] = useState<LocalServerConnection>({
    status: "idle",
  });

  const [recordings, setRecordings] = useState<RecordingItem[]>([]);
  const [activeRecordingId, setActiveRecordingId] = useState<string | null>(null);
  const recordingsRef = useRef<RecordingItem[]>([]);
  recordingsRef.current = recordings;

  // Keep localStorage synced whenever voice profiles change
  useEffect(() => {
    saveVoiceProfiles(profiles);
    if (profiles.length > 0 && !profiles.some((p) => p.id === selectedProfileId)) {
      setSelectedProfileId(profiles[0].id);
    } else if (profiles.length === 0) {
      setSelectedProfileId("");
    }
  }, [profiles, selectedProfileId]);

  // Clean up object URLs on unmount
  useEffect(() => {
    return () => {
      for (const rec of recordingsRef.current) {
        URL.revokeObjectURL(rec.audioUrl);
      }
    };
  }, []);

  const verifyApiKey = useCallback(async (keyToVerify: string) => {
    const trimmed = keyToVerify.trim();
    if (!trimmed) {
      setConnection({ status: "idle" });
      return;
    }

    setConnection({ status: "checking" });
    try {
      const response = await fetch("/api/elevenlabs/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey: trimmed }),
      });

      const data = await response.json();
      if (!response.ok) {
        setConnection({
          status: "error",
          errorCode: data?.code || "ERROR",
          errorMessage: data?.error || "Không thể xác thực ElevenLabs API Key.",
          lastCheckedAt: Date.now(),
        });
        return;
      }

      setConnection({
        status: "connected",
        tier: data.tier,
        accountStatus: data.status,
        characterCount: data.characterCount,
        characterLimit: data.characterLimit,
        remainingCharacters: data.remainingCharacters,
        nextResetUnix: data.nextResetUnix,
        lastCheckedAt: Date.now(),
      });
    } catch {
      setConnection({
        status: "error",
        errorCode: "NETWORK_ERROR",
        errorMessage: "Không thể kết nối tới máy chủ để kiểm tra API Key.",
        lastCheckedAt: Date.now(),
      });
    }
  }, []);

  const checkLocalServer = useCallback(async (rawUrl: string) => {
    const normalized = normalizeLocalServerUrl(rawUrl);
    if (!normalized) {
      setLocalConnection({
        status: "error",
        errorMessage: "Địa chỉ máy chủ Local không hợp lệ.",
        lastCheckedAt: Date.now(),
      });
      return;
    }

    setLocalConnection({ status: "checking" });
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 4500);

    try {
      const response = await fetch(`${normalized}/health`, {
        method: "GET",
        signal: controller.signal,
      });

      if (!response.ok) {
        setLocalConnection({
          status: "error",
          errorMessage: `Máy chủ Local phản hồi mã lỗi ${response.status}. Hãy kiểm tra lại cửa sổ Terminal.`,
          lastCheckedAt: Date.now(),
        });
        return;
      }

      const data = await response.json();
      setLocalConnection({
        status: "connected",
        device: typeof data?.device === "string" ? data.device : "CPU",
        activeModels: Array.isArray(data?.models) ? data.models.map(String) : [],
        version: typeof data?.version === "string" ? data.version : "1.0.0",
        lastCheckedAt: Date.now(),
      });
    } catch {
      setLocalConnection({
        status: "error",
        errorMessage: `Chưa kết nối được tới ${normalized}. Hãy đảm bảo bạn đã tải và chạy "python local_voice_server.py" trên máy tính cá nhân.`,
        lastCheckedAt: Date.now(),
      });
    } finally {
      window.clearTimeout(timeoutId);
    }
  }, []);

  // Verify stored API key on initial load if present
  useEffect(() => {
    if (apiKey.trim()) {
      void verifyApiKey(apiKey);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSaveApiKey = async (nextKey: string) => {
    setApiKey(nextKey);
    saveElevenLabsApiKey(nextKey);
    await verifyApiKey(nextKey);
  };

  const handleClearApiKey = () => {
    setApiKey("");
    saveElevenLabsApiKey("");
    setConnection({ status: "idle" });
  };

  const handleSaveLocalConfig = async (nextConfig: LocalServerConfig) => {
    setLocalConfig(nextConfig);
    saveLocalServerConfig(nextConfig);
    await checkLocalServer(nextConfig.url);
  };

  const handleAddRecording = (newItem: RecordingItem) => {
    setRecordings((prev) => {
      const next = [newItem, ...prev];
      const evicted = next.slice(5);
      for (const item of evicted) {
        URL.revokeObjectURL(item.audioUrl);
      }
      return next.slice(0, 5);
    });
    setActiveRecordingId(newItem.id);
  };

  const handleAddProfile = (
    input: Omit<VoiceProfile, "id" | "createdAt">,
    selectImmediately = false
  ): string => {
    const created: VoiceProfile = {
      id: `voice-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: input.name,
      voiceId: input.voiceId,
      styleNote: input.styleNote,
      createdAt: Date.now(),
      engine: input.engine || "elevenlabs",
      localSampleKey: input.localSampleKey,
      localSampleName: input.localSampleName,
      refText: input.refText,
    };
    setProfiles((prev) => [created, ...prev]);
    if (selectImmediately || !selectedProfileId) {
      setSelectedProfileId(created.id);
    }
    return created.id;
  };

  const handleUpdateProfile = (id: string, updates: Omit<VoiceProfile, "id" | "createdAt">) => {
    setProfiles((prev) =>
      prev.map((p) => (p.id === id ? { ...p, ...updates } : p))
    );
  };

  const handleDeleteProfile = (id: string) => {
    const target = profiles.find((p) => p.id === id);
    if (target?.engine === "local" && target.localSampleKey) {
      void deleteLocalAudioSample(target.localSampleKey);
    }
    setProfiles((prev) => prev.filter((p) => p.id !== id));
  };

  const handleImportProfiles = (incoming: Omit<VoiceProfile, "id" | "createdAt">[]): number => {
    const existingIds = new Set(profiles.map((p) => p.voiceId));
    const fresh: VoiceProfile[] = [];
    for (const item of incoming) {
      if (!item.voiceId || existingIds.has(item.voiceId)) continue;
      existingIds.add(item.voiceId);
      fresh.push({
        id: `el-${item.voiceId.slice(0, 8)}-${Math.random().toString(36).slice(2, 5)}`,
        name: item.name,
        voiceId: item.voiceId,
        styleNote: item.styleNote,
        createdAt: Date.now(),
        engine: "elevenlabs",
      });
    }
    if (fresh.length > 0) {
      setProfiles((prev) => [...fresh, ...prev]);
    }
    return fresh.length;
  };

  const handleUseProfile = (id: string) => {
    setSelectedProfileId(id);
    setActiveTab("tts");
  };

  // Single primary header action
  const hasAnyEngineReady = Boolean(apiKey.trim()) || localConnection.status === "connected";
  const headerCtaLabel = !hasAnyEngineReady
    ? "Cài đặt Local / API"
    : activeTab === "tts"
      ? "Nhân bản giọng"
      : "Mở trình TTS";

  const handleHeaderCtaClick = () => {
    if (!hasAnyEngineReady) {
      setActiveTab("settings");
    } else if (activeTab === "tts") {
      setActiveTab("profiles");
    } else {
      setActiveTab("tts");
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0D11] text-[#F1F3F5] flex flex-col">
      {/* Top Bar: 3-zone contract */}
      <header className="sticky top-0 z-30 bg-[#0B0D11]/95 backdrop-blur-md border-b border-white/[0.08]">
        <div className="max-w-[1240px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-8">
          {/* Zone 1: Single text element wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab("tts")}
            className="text-base sm:text-lg font-bold tracking-tight text-[#F1F3F5] whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-amber-500 rounded"
          >
            Voice Studio Cá Nhân
          </button>

          {/* Zone 2: Desktop primary tab links */}
          <nav
            aria-label="Điều hướng chính"
            className="hidden md:flex items-center gap-7"
          >
            {NAV_TABS.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  aria-current={isActive ? "page" : undefined}
                  className={`relative h-14 inline-flex items-center text-sm font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    isActive
                      ? "text-[#F1F3F5]"
                      : "text-[#8E97A6] hover:text-[#D4D8E0]"
                  }`}
                >
                  <span>{tab.label}</span>
                  {isActive && (
                    <span className="absolute bottom-0 inset-x-0 h-[2px] bg-amber-500" />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Single primary action button */}
          <div className="shrink-0">
            <button
              type="button"
              onClick={handleHeaderCtaClick}
              className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0B0D11] text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {headerCtaLabel}
            </button>
          </div>
        </div>

        {/* Mobile tab strip */}
        <nav
          aria-label="Điều hướng di động"
          className="md:hidden border-t border-white/[0.06] px-3 flex items-center gap-1 overflow-x-auto"
        >
          {NAV_TABS.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                aria-current={isActive ? "page" : undefined}
                className={`relative py-2.5 px-2.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  isActive ? "text-amber-400" : "text-[#8E97A6]"
                }`}
              >
                {tab.label}
                {isActive && (
                  <span className="absolute bottom-0 inset-x-2 h-[2px] bg-amber-500" />
                )}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Main Workspace Viewport */}
      <main className="flex-1 w-full max-w-[1240px] mx-auto px-4 sm:px-6 py-7 sm:py-9">
        <motion.div
          key={activeTab}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
        >
          {activeTab === "tts" && (
            <TtsWorkspace
              profiles={profiles}
              selectedProfileId={selectedProfileId}
              onSelectProfile={setSelectedProfileId}
              apiKey={apiKey}
              localConfig={localConfig}
              localConnection={localConnection}
              recordings={recordings}
              activeRecordingId={activeRecordingId}
              onSelectRecording={setActiveRecordingId}
              onAddRecording={handleAddRecording}
              onNavigateTab={setActiveTab}
            />
          )}

          {activeTab === "profiles" && (
            <VoiceProfilesTab
              profiles={profiles}
              selectedProfileId={selectedProfileId}
              apiKey={apiKey}
              isLocalServerConnected={localConnection.status === "connected"}
              onAddProfile={handleAddProfile}
              onUpdateProfile={handleUpdateProfile}
              onDeleteProfile={handleDeleteProfile}
              onImportProfiles={handleImportProfiles}
              onUseProfile={handleUseProfile}
              onNavigateTab={setActiveTab}
            />
          )}

          {activeTab === "settings" && (
            <ApiSettingsTab
              apiKey={apiKey}
              connection={connection}
              onSaveApiKey={handleSaveApiKey}
              onTestConnection={(k) => verifyApiKey(k ?? apiKey)}
              onClearApiKey={handleClearApiKey}
              localConfig={localConfig}
              localConnection={localConnection}
              onSaveLocalConfig={handleSaveLocalConfig}
              onTestLocalServer={(u) => checkLocalServer(u ?? localConfig.url)}
            />
          )}
        </motion.div>
      </main>
    </div>
  );
}
