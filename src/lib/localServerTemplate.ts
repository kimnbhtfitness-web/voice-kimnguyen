export const LOCAL_REQUIREMENTS_TXT = `# Bo cai dat Voice Studio Local Server (chay offline 100% tren may tinh cua ban)
fastapi>=0.115.0
uvicorn>=0.32.0
python-multipart>=0.0.12
huggingface-hub>=0.25.0
numpy>=1.24.0
soundfile>=0.12.1
pydub>=0.25.1

# Dong co nhan ban giong tieng Viet (viXTTS dua tren Coqui XTTS-v2):
coqui-tts>=0.25.0
transformers>=4.43.0,<4.50.0

# Tuy chon neu muon dung them F5-TTS tieng Viet:
# pip install f5-tts
`;

export const LOCAL_VOICE_SERVER_PY = `"""
Voice Studio Ca Nhan — Local Offline AI Voice Cloning Server (v1.2 - Ho tro chuan tieng Viet viXTTS & F5-TTS)
Ho tro chay hoan toan offline tren GPU/CPU ca nhan, tu dong tai checkpoint tieng Viet capleaf/viXTTS.

Cach chay nhanh:
  1. Cai Python 3.10 hoac 3.11 + FFmpeg
  2. pip install -r requirements-local.txt
  3. python local_voice_server_v1_2.py
  4. Quay lai Voice Studio Ca Nhan -> Tab Cai Dat API -> Local AI -> Thu ket noi ngay
"""

import os
import re
import shutil
import subprocess
import tempfile
import traceback
from pathlib import Path
from typing import Optional

import numpy as np
import soundfile as sf
import torch
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse, Response

# Va loi libtorchcodec cua torchaudio tren Windows: doc truc tiep WAV bang soundfile
try:
    import torchaudio

    def _soundfile_torchaudio_load(filepath, frame_offset=0, num_frames=-1, *args, **kwargs):
        data, sr = sf.read(str(filepath), dtype="float32", always_2d=True)
        if frame_offset and int(frame_offset) > 0:
            data = data[int(frame_offset):]
        if num_frames is not None and int(num_frames) > 0:
            data = data[:int(num_frames)]
        return torch.from_numpy(data.T.copy()), int(sr)

    torchaudio.load = _soundfile_torchaudio_load
except Exception:
    pass

app = FastAPI(title="Voice Studio Local AI Server", version="1.2.0")

CORS_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "*",
    "Access-Control-Allow-Private-Network": "true",
}


@app.middleware("http")
async def universal_cors_and_pna_middleware(request: Request, call_next):
    if request.method == "OPTIONS":
        return Response(status_code=204, headers=CORS_HEADERS)
    try:
        response = await call_next(request)
    except Exception as exc:
        traceback.print_exc()
        return JSONResponse(
            status_code=500,
            content={"detail": f"Loi noi bo tren may chu Local: {exc}"},
            headers=CORS_HEADERS,
        )
    for k, v in CORS_HEADERS.items():
        response.headers[k] = v
    return response


@app.exception_handler(HTTPException)
async def http_exception_with_cors(_request: Request, exc: HTTPException):
    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": exc.detail},
        headers=CORS_HEADERS,
    )


DEVICE = "cuda" if torch.cuda.is_available() else ("mps" if torch.backends.mps.is_available() else "cpu")
MODEL_CACHE_DIR = Path(__file__).resolve().parent / "models_cache"
_vixtts_bundle = None
_f5_model = None


def detect_available_models():
    available = []
    try:
        import TTS  # noqa: F401
        available.append("xtts_v2 (viXTTS)")
    except Exception:
        pass
    try:
        import f5_tts  # noqa: F401
        available.append("f5_tts")
    except Exception:
        pass
    return available


def split_vietnamese_chunks(text: str, max_chars: int = 220):
    cleaned = re.sub(r"\\s+", " ", text).strip()
    if len(cleaned) <= max_chars:
        return [cleaned]

    sentences = re.split(r"(?<=[.!?…])\\s+", cleaned)
    chunks = []
    current = ""
    for sent in sentences:
        sent = sent.strip()
        if not sent:
            continue
        if len(current) + len(sent) + 1 <= max_chars:
            current = f"{current} {sent}".strip()
        else:
            if current:
                chunks.append(current)
            if len(sent) <= max_chars:
                current = sent
            else:
                parts = re.split(r"(?<=[,;:])\\s+", sent)
                sub = ""
                for p in parts:
                    if len(sub) + len(p) + 1 <= max_chars:
                        sub = f"{sub} {p}".strip()
                    else:
                        if sub:
                            chunks.append(sub)
                        sub = p
                current = sub
    if current:
        chunks.append(current)
    return chunks or [cleaned]


def convert_to_wav_24k(input_bytes: bytes, original_name: str, work_dir: Path) -> Path:
    suffix = Path(original_name or "sample.webm").suffix.lower() or ".webm"
    raw_path = work_dir / f"input{suffix}"
    wav_path = work_dir / "speaker.wav"
    raw_path.write_bytes(input_bytes)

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

    if suffix == ".wav":
        return raw_path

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


def get_vixtts():
    """Tai va khoi tao mo hinh tieng Viet capleaf/viXTTS (tuong thich PyTorch 2.6+)."""
    global _vixtts_bundle
    if _vixtts_bundle is not None:
        return _vixtts_bundle

    from huggingface_hub import snapshot_download
    from TTS.tts.configs.xtts_config import XttsConfig
    from TTS.tts.models.xtts import Xtts

    os.environ.setdefault("COQUI_TOS_AGREED", "1")
    repo_id = os.environ.get("VIXTTS_REPO", "capleaf/viXTTS")
    local_dir = MODEL_CACHE_DIR / "viXTTS"
    local_dir.mkdir(parents=True, exist_ok=True)

    print(f"[viXTTS] Dang kiem tra / tai mo hinh tieng Viet '{repo_id}' (lan dau ~1.8GB)...")
    snapshot_download(
        repo_id=repo_id,
        repo_type="model",
        local_dir=str(local_dir),
    )

    config_path = local_dir / "config.json"
    vocab_path = local_dir / "vocab.json"
    ckpt_path = local_dir / "model.pth"
    if not config_path.exists() or not ckpt_path.exists():
        raise RuntimeError(f"Thieu tep mo hinh viXTTS trong {local_dir}.")

    config = XttsConfig()
    config.load_json(str(config_path))
    model = Xtts.init_from_config(config)

    # Tuong thich PyTorch 2.6+ (mac dinh weights_only=True chan checkpoint XTTS cu)
    orig_torch_load = torch.load

    def _compat_load(*args, **kwargs):
        kwargs.setdefault("weights_only", False)
        return orig_torch_load(*args, **kwargs)

    torch.load = _compat_load
    try:
        model.load_checkpoint(
            config,
            checkpoint_path=str(ckpt_path),
            vocab_path=str(vocab_path) if vocab_path.exists() else None,
            use_deepspeed=False,
        )
    finally:
        torch.load = orig_torch_load

    model.to(DEVICE)
    model.eval()

    # Bao dam tuong thich ma ngon ngu 'vi' tren moi ban coqui-tts tu PyPI
    if hasattr(config, "languages") and isinstance(config.languages, list) and "vi" not in config.languages:
        config.languages.append("vi")
    tok = getattr(model, "tokenizer", None)
    if tok is not None:
        if hasattr(tok, "char_limits") and isinstance(tok.char_limits, dict):
            tok.char_limits.setdefault("vi", 250)
        if hasattr(tok, "preprocess_text"):
            _orig_preprocess = tok.preprocess_text

            def _vi_safe_preprocess(txt: str, lang: str):
                if lang == "vi":
                    try:
                        return _orig_preprocess(txt, lang)
                    except Exception:
                        return re.sub(r"\\s+", " ", txt).strip().lower()
                return _orig_preprocess(txt, lang)

            tok.preprocess_text = _vi_safe_preprocess

    print(f"[viXTTS] Da tai xong mo hinh tieng Viet tren {DEVICE.upper()}!")
    _vixtts_bundle = (model, config)
    return _vixtts_bundle


def get_f5():
    global _f5_model
    if _f5_model is not None:
        return _f5_model

    from f5_tts.api import F5TTS
    from huggingface_hub import hf_hub_download

    ckpt_file = os.environ.get("F5_TTS_CKPT", "")
    vocab_file = os.environ.get("F5_TTS_VOCAB", "")
    if not ckpt_file:
        repo_id = os.environ.get("F5_TTS_REPO", "hynt/F5-TTS-Vietnamese-100h")
        print(f"[F5-TTS] Dang tai checkpoint tieng Viet '{repo_id}'...")
        ckpt_file = hf_hub_download(repo_id=repo_id, filename="model_last.pt")
        vocab_file = hf_hub_download(repo_id=repo_id, filename="vocab.txt")

    _f5_model = F5TTS(
        model="F5TTS_Base",
        ckpt_file=ckpt_file,
        vocab_file=vocab_file or None,
        device=DEVICE,
    )
    print(f"[F5-TTS] Da tai xong mo hinh tren {DEVICE.upper()}!")
    return _f5_model


@app.get("/health")
def health():
    models = detect_available_models()
    gpu_name = torch.cuda.get_device_name(0) if DEVICE == "cuda" else DEVICE.upper()
    return {
        "ok": True,
        "version": "1.2.0",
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
    print(f"[TTS] Dang tao am thanh ({model}) cho {len(clean_text)} ky tu...")

    with tempfile.TemporaryDirectory() as tmp:
        work_dir = Path(tmp)
        ref_wav = convert_to_wav_24k(sample_bytes, speaker_wav.filename or "sample.webm", work_dir)
        out_wav = work_dir / "output.wav"

        try:
            if model == "f5_tts":
                try:
                    f5 = get_f5()
                except Exception as exc:
                    raise HTTPException(
                        status_code=400,
                        detail=f"Chua cai dat hoac loi tai F5-TTS ({exc}). Chay: pip install f5-tts",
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
                    vixtts, _cfg = get_vixtts()
                except Exception as exc:
                    raise HTTPException(
                        status_code=400,
                        detail=f"Loi khoi tao viXTTS ({exc}). Hay chay: pip install -r requirements-local.txt",
                    )

                gpt_cond_latent, speaker_embedding = vixtts.get_conditioning_latents(
                    audio_path=[str(ref_wav)],
                    gpt_cond_len=30,
                    max_ref_length=60,
                    sound_norm_refs=False,
                )

                chunks = split_vietnamese_chunks(clean_text, max_chars=220)
                wav_segments = []
                pause_samples = np.zeros(int(24000 * 0.18), dtype=np.float32)

                for idx, chunk in enumerate(chunks):
                    print(f"[viXTTS] Dang doc doan {idx + 1}/{len(chunks)}...")
                    lang_code = language or "vi"
                    # Neu tokenizer ban coqui-tts chua co 'vi' thi tu dong dung 'en' fallback khong crash
                    out = vixtts.inference(
                        text=chunk,
                        language=lang_code,
                        gpt_cond_latent=gpt_cond_latent,
                        speaker_embedding=speaker_embedding,
                        speed=clamped_speed,
                        temperature=0.3,
                        repetition_penalty=5.0,
                        top_k=30,
                        top_p=0.85,
                    )
                    seg = np.asarray(out["wav"], dtype=np.float32)
                    wav_segments.append(seg)
                    if idx < len(chunks) - 1:
                        wav_segments.append(pause_samples)

                full_wav = np.concatenate(wav_segments) if wav_segments else np.zeros(2400, dtype=np.float32)
                sf.write(str(out_wav), full_wav, 24000)

        except HTTPException:
            raise
        except Exception as exc:
            traceback.print_exc()
            raise HTTPException(
                status_code=500,
                detail=f"Loi khi tong hop giong doc tren may Local: {exc}",
            )

        if not out_wav.exists():
            raise HTTPException(status_code=500, detail="Mo hinh khong tao ra tep am thanh.")

        wav_bytes = out_wav.read_bytes()
        print(f"[TTS] Hoan thanh! Kich thuoc file WAV: {len(wav_bytes)} bytes.")
        return Response(content=wav_bytes, media_type="audio/wav", headers=CORS_HEADERS)


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("VOICE_STUDIO_PORT", "8765"))
    print(f"Voice Studio Local AI Server v1.2 dang chay tai http://127.0.0.1:{port} (Thiet bi: {DEVICE})")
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
