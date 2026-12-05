export const LOCAL_REQUIREMENTS_TXT = `# Bo cai dat Voice Studio Local Server (chay offline 100% tren may tinh cua ban)
fastapi>=0.115.0
uvicorn>=0.32.0
python-multipart>=0.0.12
soundfile>=0.12.1
pydub>=0.25.1

# Chinh 1 trong 2 dong co nhan ban giong tuy theo nhu cau (cai it nhat 1):
# 1. Coqui XTTS-v2 (ho tro truc tiep tieng Viet 'vi', on dinh, de cai):
coqui-tts>=0.25.0

# 2. F5-TTS (tuy chon, doc tieng Viet cuc ky tu nhien voi checkpoint tieng Viet):
# pip install f5-tts
`;

export const LOCAL_VOICE_SERVER_PY = `"""
Voice Studio Ca Nhan — Local Offline AI Voice Cloning Server
Ho tro chay hoan toan offline tren GPU/CPU ca nhan voi XTTS-v2 va F5-TTS.

Cach chay nhanh:
  1. Cai Python 3.10 hoac 3.11 + FFmpeg (neu dung mp3/webm tu trinh duyet)
  2. pip install -r requirements-local.txt
  3. python local_voice_server.py
  4. Quay lai Voice Studio Ca Nhan -> Tab Cai Dat API -> May chu AI Local -> Kiem tra ket noi
"""

import io
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Optional

import torch
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response

app = FastAPI(title="Voice Studio Local AI Server", version="1.0.0")

# Cho phep ket noi truc tiep tu trinh duyet (bao gom HTTPS -> http://127.0.0.1)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def add_private_network_header(request: Request, call_next):
    response = await call_next(request)
    response.headers["Access-Control-Allow-Private-Network"] = "true"
    return response


DEVICE = "cuda" if torch.cuda.is_available() else ("mps" if torch.backends.mps.is_available() else "cpu")
_xtts_model = None
_f5_model = None


def detect_available_models():
    available = []
    try:
        import TTS  # noqa: F401
        available.append("xtts_v2")
    except Exception:
        pass
    try:
        import f5_tts  # noqa: F401
        available.append("f5_tts")
    except Exception:
        pass
    return available


def convert_to_wav_24k(input_bytes: bytes, original_name: str, work_dir: Path) -> Path:
    suffix = Path(original_name or "sample.webm").suffix.lower() or ".webm"
    raw_path = work_dir / f"input{suffix}"
    wav_path = work_dir / "speaker.wav"
    raw_path.write_bytes(input_bytes)

    if suffix == ".wav":
        return raw_path

    ffmpeg_bin = shutil.which("ffmpeg")
    if ffmpeg_bin:
        cmd = [
            ffmpeg_bin,
            "-y",
            "-i",
            str(raw_path),
            "-ac",
            "1",
            "-ar",
            "24000",
            str(wav_path),
        ]
        result = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        if result.returncode == 0 and wav_path.exists():
            return wav_path

    try:
        from pydub import AudioSegment

        audio = AudioSegment.from_file(str(raw_path))
        audio = audio.set_channels(1).set_frame_rate(24000)
        audio.export(str(wav_path), format="wav")
        return wav_path
    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail=f"Khong the chuyen file mau sang WAV. Hay cai FFmpeg hoac tai len file .wav truc tiep ({exc}).",
        )


def get_xtts():
    global _xtts_model
    if _xtts_model is None:
        from TTS.api import TTS

        os.environ.setdefault("COQUI_TOS_AGREED", "1")
        _xtts_model = TTS("tts_models/multilingual/multi-dataset/xtts_v2").to(DEVICE)
    return _xtts_model


def get_f5():
    global _f5_model
    if _f5_model is None:
        from f5_tts.api import F5TTS

        # Ban co the dat bien moi truong F5_TTS_CKPT tro den checkpoint F5-TTS-Vietnamese
        ckpt_file = os.environ.get("F5_TTS_CKPT", "")
        vocab_file = os.environ.get("F5_TTS_VOCAB", "")
        if ckpt_file:
            _f5_model = F5TTS(ckpt_file=ckpt_file, vocab_file=vocab_file or None, device=DEVICE)
        else:
            _f5_model = F5TTS(device=DEVICE)
    return _f5_model


@app.get("/health")
def health():
    models = detect_available_models()
    gpu_name = torch.cuda.get_device_name(0) if DEVICE == "cuda" else DEVICE.upper()
    return {
        "ok": True,
        "version": "1.0.0",
        "device": gpu_name,
        "models": models,
    }


@app.post("/tts")
async def synthesize_local(
    text: str = Form(...),
    model: str = Form("xtts_v2"),
    language: str = Form("vi"),
    speed: float = Form(1.0),
    ref_text: Optional[str] = Form(""),
    speaker_wav: UploadFile = File(...),
):
    clean_text = text.strip()
    if not clean_text:
        raise HTTPException(status_code=400, detail="Thieu noi dung van ban can doc.")

    sample_bytes = await speaker_wav.read()
    if not sample_bytes:
        raise HTTPException(status_code=400, detail="Thieu tep mau giong noi.")

    clamped_speed = max(0.7, min(1.2, float(speed)))

    with tempfile.TemporaryDirectory() as tmp:
        work_dir = Path(tmp)
        ref_wav = convert_to_wav_24k(sample_bytes, speaker_wav.filename or "sample.webm", work_dir)
        out_wav = work_dir / "output.wav"

        if model == "f5_tts":
            try:
                f5 = get_f5()
            except Exception as exc:
                raise HTTPException(
                    status_code=400,
                    detail=f"Chua cai dat thu vien f5-tts tren may cua ban ({exc}). Chay: pip install f5-tts",
                )

            f5.infer(
                ref_file=str(ref_wav),
                ref_text=(ref_text or "").strip(),
                gen_text=clean_text,
                file_wave=str(out_wav),
                speed=clamped_speed,
            )
        else:
            try:
                tts = get_xtts()
            except Exception as exc:
                raise HTTPException(
                    status_code=400,
                    detail=f"Chua cai dat thu vien coqui-tts tren may cua ban ({exc}). Chay: pip install coqui-tts",
                )

            tts.tts_to_file(
                text=clean_text,
                speaker_wav=str(ref_wav),
                language=language or "vi",
                speed=clamped_speed,
                file_path=str(out_wav),
            )

        if not out_wav.exists():
            raise HTTPException(status_code=500, detail="Mo hinh khong tao ra tep am thanh.")

        wav_bytes = out_wav.read_bytes()
        return Response(content=wav_bytes, media_type="audio/wav")


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("VOICE_STUDIO_PORT", "8765"))
    print(f"Voice Studio Local AI Server dang chay tai http://127.0.0.1:{port} (Thiet bi: {DEVICE})")
    uvicorn.run(app, host="127.0.0.1", port=port)
`;

export function downloadTextFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
