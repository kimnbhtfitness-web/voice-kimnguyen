import { useEffect, useRef, useState } from "react";
import { Download, FileText, Pause, Play, RotateCcw, RotateCw, Volume2 } from "lucide-react";
import { RecordingItem } from "../types";
import { buildDownloadFilename, formatDuration, formatTimestamp } from "../lib/storage";
import { downloadSrtFile } from "../lib/audioStitcher";

interface AudioPlayerProps {
  recording: RecordingItem;
  autoPlayKey: string;
}

export function AudioPlayer({ recording, autoPlayKey }: AudioPlayerProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    setCurrentTime(0);
    setDuration(0);
    setIsPlaying(false);
    audio.load();

    if (autoPlayKey) {
      audio
        .play()
        .then(() => setIsPlaying(true))
        .catch(() => setIsPlaying(false));
    }
  }, [recording.audioUrl, autoPlayKey]);

  const togglePlay = async () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
    } else {
      try {
        await audio.play();
        setIsPlaying(true);
      } catch {
        setIsPlaying(false);
      }
    }
  };

  const handleSeek = (nextTime: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const clamped = Math.min(duration || 0, Math.max(0, nextTime));
    audio.currentTime = clamped;
    setCurrentTime(clamped);
  };

  const format = recording.format || "mp3";

  const handleDownload = () => {
    const link = document.createElement("a");
    link.href = recording.audioUrl;
    link.download = buildDownloadFilename(recording.voiceName, recording.createdAt, format);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const progressPercent = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  return (
    <div className="bg-[#12151C] border border-white/[0.08] rounded-xl p-5">
      <audio
        ref={audioRef}
        src={recording.audioUrl}
        preload="metadata"
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onEnded={() => setIsPlaying(false)}
        onPause={() => setIsPlaying(false)}
        onPlay={() => setIsPlaying(true)}
      />

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-white/[0.06]">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-[#F1F3F5] truncate">{recording.voiceName}</p>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#949CA9] font-mono tabular-nums">
            <span>{formatTimestamp(recording.createdAt)}</span>
            <span aria-hidden="true">·</span>
            <span>{recording.charCount.toLocaleString("vi-VN")} ký tự</span>
            {recording.chunkCount && recording.chunkCount > 1 && (
              <>
                <span aria-hidden="true">·</span>
                <span>Ghép {recording.chunkCount} đoạn</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span>Tốc độ {recording.settings.speed.toFixed(2)}x</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {recording.subtitles && recording.subtitles.length > 0 && (
            <button
              type="button"
              onClick={() => downloadSrtFile(recording.voiceName, recording.createdAt, recording.subtitles!)}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#D4D8E0] bg-white/[0.04] hover:bg-white/[0.1] border border-white/[0.1] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-amber-500"
            >
              <FileText className="w-3.5 h-3.5 text-amber-400" />
              <span>Phụ đề (.srt)</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleDownload}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-[#F1F3F5] bg-white/[0.06] hover:bg-white/[0.11] border border-white/[0.1] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-amber-500"
          >
            <Download className="w-3.5 h-3.5 text-amber-400" />
            <span>Tải xuống (.{format})</span>
          </button>
        </div>
      </div>

      <div className="pt-4 flex flex-col gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={togglePlay}
            aria-label={isPlaying ? "Tạm dừng" : "Phát âm thanh"}
            className="w-11 h-11 rounded-full bg-amber-500 hover:bg-amber-400 text-[#0B0D11] flex items-center justify-center shrink-0 transition-transform active:scale-95 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
          >
            {isPlaying ? <Pause className="w-5 h-5 fill-current" /> : <Play className="w-5 h-5 fill-current ml-0.5" />}
          </button>

          <button
            type="button"
            onClick={() => handleSeek(currentTime - 5)}
            aria-label="Tua lùi 5 giây"
            title="Tua lùi 5 giây"
            className="w-9 h-9 rounded-lg border border-white/[0.08] bg-white/[0.03] hover:bg-white/[0.08] text-[#C8CDD6] hover:text-white flex items-center justify-center shrink-0 transition-colors cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => handleSeek(currentTime + 5)}
            aria-label="Tua tới 5 giây"
            title="Tua tới 5 giây"
            className="w-9 h-9 rounded-lg border border-white/[0.08] bg-white/[0.03] hover:bg-white/[0.08] text-[#C8CDD6] hover:text-white flex items-center justify-center shrink-0 transition-colors cursor-pointer"
          >
            <RotateCw className="w-4 h-4" />
          </button>

          <div className="flex-1 min-w-0 flex flex-col gap-1.5">
            <div className="relative flex items-center h-5">
              <div className="w-full h-1.5 rounded-full bg-white/[0.1] overflow-hidden pointer-events-none">
                <div
                  className="h-full bg-amber-500 rounded-full transition-[width] duration-75"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
              <input
                type="range"
                min={0}
                max={duration || 0}
                step={0.05}
                value={currentTime}
                onChange={(e) => handleSeek(Number(e.target.value))}
                aria-label="Thanh tua âm thanh"
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              />
            </div>

            <div className="flex items-center justify-between text-xs font-mono tabular-nums text-[#949CA9]">
              <span>{formatDuration(currentTime)}</span>
              <span className="inline-flex items-center gap-1.5 text-[#788191]">
                <Volume2 className="w-3.5 h-3.5" />
                <span>{format.toUpperCase()}</span>
              </span>
              <span>{formatDuration(duration)}</span>
            </div>
          </div>
        </div>

        <p className="text-xs text-[#949CA9] line-clamp-2 leading-relaxed pt-1">
          “{recording.text}”
        </p>
      </div>
    </div>
  );
}
