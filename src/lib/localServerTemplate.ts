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
transformers>=4.43.0

# Tuy chon neu muon dung them F5-TTS tieng Viet:
# pip install f5-tts
`;

export const LOCAL_VOICE_SERVER_PY = `"""
Voice Studio Ca Nhan — Local Offline AI Voice Cloning & Training Server (v1.5.2)
Tinh nang moi:
  - Tu dong nap san (warm-up) mo hinh XTTS-v2 & bo nho dem giong (.pt) ngay khi khoi dong server
  - Tang toc manh tren CPU: bat buoc KV-Cache, torch.inference_mode(), num_beams=1, chia doan <=90 ky tu
  - Huan luyen ho so giong da mau (POST /train-voice) va luu cache speaker latents (.pt) trong trained_voices/
  - Day du header CORS & Private Network Access (Access-Control-Allow-Private-Network: true, Access-Control-Allow-Origin: *)
  - Bao loi tuc thi qua GET /status de giao dien dung ngay khi co su co

Cach chay nhanh:
  1. Cai Python 3.10 hoac 3.11 + FFmpeg
  2. pip install -r requirements-local.txt
  3. python local_voice_server_v1_5.py
  4. Quay lai Voice Studio Ca Nhan -> Tab Cai Dat API -> Local AI -> Thu ket noi ngay
"""

import asyncio
from contextlib import asynccontextmanager
import hashlib
import inspect
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import traceback
import types
from pathlib import Path
from typing import List, Optional

import numpy as np
import soundfile as sf
import torch
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.exceptions import RequestValidationError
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

CORS_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "*",
    "Access-Control-Allow-Private-Network": "true",
    "Access-Control-Expose-Headers": "*",
}


def _apply_cors_headers(response: Response) -> Response:
    for k, v in CORS_HEADERS.items():
        response.headers[k] = v
    return response


@asynccontextmanager
async def _lifespan(_app: FastAPI):
    # Khoi dong warm-up mo hinh XTTS-v2 & nap cache .pt tren luong nen de cong 8765 phan hoi ngay
    t = threading.Thread(target=_warmup_on_startup, name="xtts-warmup", daemon=True)
    t.start()
    yield


app = FastAPI(title="Voice Studio Local AI Server", version="1.5.2", lifespan=_lifespan)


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
    return _apply_cors_headers(response)


@app.exception_handler(HTTPException)
async def http_exception_with_cors(_request: Request, exc: HTTPException):
    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": exc.detail},
        headers=CORS_HEADERS,
    )


@app.exception_handler(RequestValidationError)
async def validation_exception_with_cors(_request: Request, exc: RequestValidationError):
    return JSONResponse(
        status_code=422,
        content={"detail": f"Du lieu gui len may chu Local khong hop le: {exc}"},
        headers=CORS_HEADERS,
    )


@app.exception_handler(Exception)
async def unhandled_exception_with_cors(_request: Request, exc: Exception):
    traceback.print_exc()
    return JSONResponse(
        status_code=500,
        content={"detail": f"Loi khong mong muon tren may chu Local: {exc}"},
        headers=CORS_HEADERS,
    )


DEVICE = "cuda" if torch.cuda.is_available() else ("mps" if torch.backends.mps.is_available() else "cpu")
if DEVICE == "cpu":
    # Giu so luong CPU o muc toi uu cho PyTorch (tranh qua it luong gay cham)
    if torch.get_num_threads() < 2:
        torch.set_num_threads(max(2, min(os.cpu_count() or 4, 4)))
BASE_DIR = Path(__file__).resolve().parent
MODEL_CACHE_DIR = BASE_DIR / "models_cache"
TRAINED_VOICES_DIR = BASE_DIR / "trained_voices"
TRAINED_VOICES_DIR.mkdir(parents=True, exist_ok=True)

_vixtts_bundle = None
_f5_model = None
_speaker_cache = {}
_synth_lock = threading.Lock()
_warmup_in_progress = False
_warmup_error = None

_job_state = {
    "busy": False,
    "stage": "idle",
    "message": "San sang nhan yeu cau.",
    "chunkIndex": 0,
    "chunkTotal": 0,
    "tokensGenerated": 0,
    "maxTokens": 0,
    "startedAt": 0.0,
    "lastError": None,
}


def _set_job(stage: str, message: str, **extra):
    _job_state["stage"] = stage
    _job_state["message"] = message
    for k, v in extra.items():
        _job_state[k] = v


def _safe_voice_id(raw_id: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_-]", "_", (raw_id or "").strip())
    return cleaned[:80]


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


def split_vietnamese_chunks(text: str, max_chars: int = 90):
    cleaned = re.sub(r"\\s+", " ", text).strip()
    if not cleaned:
        return []

    def _ensure_punct(s: str) -> str:
        s = re.sub(r"[,;:\\s]+$", "", s.strip()).strip()
        if s and not re.search(r"[.!?…]$", s):
            return s + "."
        return s

    if len(cleaned) <= max_chars:
        return [_ensure_punct(cleaned)]

    sentences = re.split(r"(?<=[.!?…])\\s+", cleaned)
    chunks = []
    current = ""
    for sent in sentences:
        sent = sent.strip()
        if not sent:
            continue
        if len(current) + len(sent) + (1 if current else 0) <= max_chars:
            current = f"{current} {sent}".strip()
        else:
            if current:
                chunks.append(_ensure_punct(current))
                current = ""
            if len(sent) <= max_chars:
                current = sent
            else:
                parts = re.split(r"(?<=[,;:])\\s+", sent)
                sub = ""
                for p in parts:
                    p = p.strip()
                    if not p:
                        continue
                    if len(p) > max_chars:
                        if sub:
                            chunks.append(_ensure_punct(sub))
                            sub = ""
                        words = p.split()
                        wbuf = ""
                        for w in words:
                            if wbuf and len(wbuf) + len(w) + 1 > max_chars:
                                chunks.append(_ensure_punct(wbuf))
                                wbuf = w
                            else:
                                wbuf = f"{wbuf} {w}".strip()
                        if wbuf:
                            sub = wbuf
                    elif len(sub) + len(p) + (1 if sub else 0) <= max_chars:
                        sub = f"{sub} {p}".strip()
                    else:
                        if sub:
                            chunks.append(_ensure_punct(sub))
                        sub = p
                current = sub
    if current:
        chunks.append(_ensure_punct(current))
    return chunks or [_ensure_punct(cleaned)]


def convert_to_clean_wav_24k(
    input_bytes: bytes,
    original_name: str,
    work_dir: Path,
    index: int = 0,
    studio_clean: bool = True,
) -> Path:
    suffix = Path(original_name or "sample.webm").suffix.lower() or ".webm"
    raw_path = work_dir / f"input_{index}{suffix}"
    wav_path = work_dir / f"speaker_{index}.wav"
    raw_path.write_bytes(input_bytes)

    ffmpeg_bin = shutil.which("ffmpeg")
    if ffmpeg_bin:
        # 1. Thu loc tap am nhe + cat khoang lang dau/cuoi + chuan hoa am luong de giong mau ro net nhat
        if studio_clean:
            clean_filter = (
                "highpass=f=75,"
                "silenceremove=start_periods=1:start_duration=0.1:start_threshold=-42dB,"
                "areverse,"
                "silenceremove=start_periods=1:start_duration=0.1:start_threshold=-42dB,"
                "areverse,"
                "loudnorm=I=-16:TP=-1.5:LRA=11"
            )
            cmd_clean = [
                ffmpeg_bin,
                "-y",
                "-i",
                str(raw_path),
                "-af",
                clean_filter,
                "-ac",
                "1",
                "-ar",
                "24000",
                "-c:a",
                "pcm_s16le",
                str(wav_path),
            ]
            res_clean = subprocess.run(cmd_clean, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            if res_clean.returncode == 0 and wav_path.exists() and wav_path.stat().st_size > 8000:
                return wav_path

        # 2. Fallback chuyen WAV 24kHz tieu chuan
        cmd = [
            ffmpeg_bin,
            "-y",
            "-i",
            str(raw_path),
            "-ac",
            "1",
            "-ar",
            "24000",
            "-c:a",
            "pcm_s16le",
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


def _patch_gpt_inference_compat(model):
    """Va loi tuong thich past_key_values / get_seq_length + theo doi tien do token + chong treo."""
    gpt_mod = getattr(model, "gpt", None)
    gpt_inf = getattr(gpt_mod, "gpt_inference", None)
    if gpt_inf is None:
        return

    try:
        from transformers.modeling_outputs import CausalLMOutputWithCrossAttentions as _CausalLMOutput
    except Exception:
        from transformers.modeling_outputs import CausalLMOutputWithPast as _CausalLMOutput

    tf_sig = inspect.signature(gpt_inf.transformer.forward)
    tf_param_names = set(tf_sig.parameters.keys())
    tf_accepts_kwargs = any(
        p.kind == inspect.Parameter.VAR_KEYWORD for p in tf_sig.parameters.values()
    )
    out_sig = inspect.signature(_CausalLMOutput.__init__)
    out_param_names = set(out_sig.parameters.keys())
    stop_audio_token = getattr(gpt_mod, "stop_audio_token", None)

    def _get_past_len(pkv) -> int:
        if pkv is None:
            return 0
        if hasattr(pkv, "get_seq_length"):
            try:
                return int(pkv.get_seq_length())
            except Exception:
                pass
        if isinstance(pkv, (tuple, list)) and len(pkv) > 0:
            first = pkv[0]
            if isinstance(first, (tuple, list)) and len(first) > 0 and hasattr(first[0], "shape"):
                return int(first[0].shape[-2])
        return 0

    gpt_inf.kv_cache = True
    gpt_inf._vs_step_count = 0
    gpt_inf._vs_max_tokens = 220
    if getattr(gpt_inf, "config", None) is not None:
        gpt_inf.config.use_cache = True
    if getattr(gpt_inf, "generation_config", None) is not None:
        gpt_inf.generation_config.use_cache = True
        gpt_inf.generation_config.num_beams = 1
    if getattr(gpt_inf, "transformer", None) is not None and getattr(gpt_inf.transformer, "config", None) is not None:
        gpt_inf.transformer.config.use_cache = True

    def _safe_prepare_inputs_for_generation(self, input_ids, past_key_values=None, **kwargs):
        if past_key_values is None:
            past_key_values = kwargs.get("past", None)
        token_type_ids = kwargs.get("token_type_ids", None)
        past_len = _get_past_len(past_key_values)

        if not getattr(self, "kv_cache", True):
            past_key_values = None
            past_len = 0

        if past_len > 0:
            input_ids = input_ids[:, -1].unsqueeze(-1)
            if token_type_ids is not None:
                token_type_ids = token_type_ids[:, -1].unsqueeze(-1)

        attention_mask = kwargs.get("attention_mask", None)
        position_ids = kwargs.get("position_ids", None)
        if attention_mask is not None and position_ids is None:
            position_ids = attention_mask.long().cumsum(-1) - 1
            position_ids.masked_fill_(attention_mask == 0, 1)
            if past_len > 0:
                position_ids = position_ids[:, -1].unsqueeze(-1)
        else:
            position_ids = None

        return {
            "input_ids": input_ids,
            "past_key_values": past_key_values,
            "use_cache": True if getattr(self, "kv_cache", True) else kwargs.get("use_cache", False),
            "position_ids": position_ids,
            "attention_mask": attention_mask,
            "token_type_ids": token_type_ids,
        }

    def _safe_forward(
        self,
        inputs_embeds=None,
        past_key_values=None,
        attention_mask=None,
        token_type_ids=None,
        position_ids=None,
        head_mask=None,
        input_ids=None,
        encoder_hidden_states=None,
        encoder_attention_mask=None,
        labels=None,
        use_cache=None,
        output_attentions=None,
        output_hidden_states=None,
        return_dict=None,
        **kwargs,
    ):
        cached_prefix = getattr(self, "cached_prefix_emb", None)
        if cached_prefix is None:
            cached_prefix = getattr(self, "cached_mel_emb", None)
        assert cached_prefix is not None
        assert inputs_embeds is None
        assert labels is None

        return_dict = return_dict if return_dict is not None else self.config.use_return_dict
        use_cache = True

        prefix_len = int(cached_prefix.shape[1])
        past_len = _get_past_len(past_key_values)

        # Luon dem so buoc sinh token (khong bao gio reset khi past_len == 0)
        self._vs_step_count = int(getattr(self, "_vs_step_count", 0)) + 1
        step_now = self._vs_step_count
        max_toks = int(getattr(self, "_vs_max_tokens", 220))
        _job_state["tokensGenerated"] = step_now
        _job_state["maxTokens"] = max_toks
        if step_now == 1 or step_now % 8 == 0:
            kv_tag = "KV=ON" if past_len > 0 else ("INIT" if step_now == 1 else "KV=OFF")
            print(f"[viXTTS] Dang sinh am thanh: {step_now}/{max_toks} token ({DEVICE.upper()}, {kv_tag})...")
            _job_state["message"] = f"Dang sinh am thanh: {step_now}/{max_toks} token ({DEVICE.upper()}, {kv_tag})"

        if past_len == 0:
            if input_ids.shape[1] > prefix_len:
                gen_inputs = input_ids[:, prefix_len:]
            else:
                gen_inputs = input_ids
            gen_emb = self.embeddings(gen_inputs)
            gen_emb = gen_emb + self.pos_embedding(gen_emb)
            if cached_prefix.shape[0] != gen_emb.shape[0]:
                prefix_emb = cached_prefix.repeat_interleave(
                    gen_emb.shape[0] // cached_prefix.shape[0], 0
                )
            else:
                prefix_emb = cached_prefix
            emb = torch.cat([prefix_emb, gen_emb], dim=1)

            if attention_mask is not None and attention_mask.shape[1] < emb.shape[1]:
                pad_len = emb.shape[1] - attention_mask.shape[1]
                prefix_mask = torch.ones(
                    (attention_mask.shape[0], pad_len),
                    dtype=attention_mask.dtype,
                    device=attention_mask.device,
                )
                attention_mask = torch.cat([prefix_mask, attention_mask], dim=1)
                position_ids = None
        else:
            emb = self.embeddings(input_ids)
            pos_idx = max(0, past_len - prefix_len)
            emb = emb + self.pos_embedding.get_fixed_embedding(pos_idx, input_ids.device)

            expected_mask_len = past_len + int(input_ids.shape[1])
            if attention_mask is not None and attention_mask.shape[1] < expected_mask_len:
                pad_len = expected_mask_len - attention_mask.shape[1]
                extra_mask = torch.ones(
                    (attention_mask.shape[0], pad_len),
                    dtype=attention_mask.dtype,
                    device=attention_mask.device,
                )
                attention_mask = torch.cat([extra_mask, attention_mask], dim=1)
                position_ids = None

        tf_kwargs = {
            "inputs_embeds": emb,
            "past_key_values": past_key_values,
            "attention_mask": attention_mask,
            "token_type_ids": token_type_ids,
            "position_ids": position_ids,
            "head_mask": head_mask,
            "encoder_hidden_states": encoder_hidden_states,
            "encoder_attention_mask": encoder_attention_mask,
            "use_cache": True,
            "output_attentions": output_attentions,
            "output_hidden_states": output_hidden_states,
            "return_dict": True,
        }
        if not tf_accepts_kwargs:
            tf_kwargs = {k: v for k, v in tf_kwargs.items() if k in tf_param_names}

        transformer_outputs = self.transformer(**tf_kwargs)
        hidden_states = transformer_outputs[0]
        lm_logits = self.lm_head(hidden_states)

        if (
            stop_audio_token is not None
            and step_now >= max_toks
            and stop_audio_token < lm_logits.shape[-1]
        ):
            lm_logits = lm_logits.clone()
            lm_logits[:, -1, :] = -1e4
            lm_logits[:, -1, int(stop_audio_token)] = 1e4

        next_pkv = getattr(transformer_outputs, "past_key_values", None)
        if next_pkv is None and isinstance(transformer_outputs, (tuple, list)) and len(transformer_outputs) > 1:
            next_pkv = transformer_outputs[1]

        if not return_dict:
            return (lm_logits, next_pkv)

        out_kwargs = {
            "loss": None,
            "logits": lm_logits,
            "past_key_values": next_pkv,
            "hidden_states": getattr(transformer_outputs, "hidden_states", None),
            "attentions": getattr(transformer_outputs, "attentions", None),
            "cross_attentions": getattr(transformer_outputs, "cross_attentions", None),
        }
        out_kwargs = {k: v for k, v in out_kwargs.items() if k in out_param_names}
        return _CausalLMOutput(**out_kwargs)

    gpt_inf.prepare_inputs_for_generation = types.MethodType(_safe_prepare_inputs_for_generation, gpt_inf)
    gpt_inf.forward = types.MethodType(_safe_forward, gpt_inf)
    print("[viXTTS] Da kich hoat ban va GPT2InferenceModel v1.6 (KV-Cache + theo doi token + chong treo CPU).")


def get_vixtts():
    """Tai va khoi tao mo hinh tieng Viet capleaf/viXTTS (tuong thich PyTorch 2.6+ & transformers 4.43-5.x)."""
    global _vixtts_bundle
    if _vixtts_bundle is not None:
        return _vixtts_bundle

    _set_job("loading_model", "Dang tai mo hinh viXTTS vao RAM (lan dau mat 20-40 giay)...")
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
    if hasattr(config, "model_args") and hasattr(config.model_args, "kv_cache"):
        config.model_args.kv_cache = True
    model = Xtts.init_from_config(config)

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
    _patch_gpt_inference_compat(model)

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

    _set_job("loading_model", "Dang tai mo hinh F5-TTS tieng Viet...")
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


def _extract_and_save_voice_profile(
    vixtts,
    wav_paths: List[Path],
    trained_voice_id: str = "",
):
    """Trich xuat dac trung giong tu nhieu mau (da ngu dieu) va luu tep .pt vinh vien."""
    _set_job(
        "extracting_voice",
        f"Dang huan luyen dac trung giong tu {len(wav_paths)} mau am thanh...",
    )
    with torch.inference_mode():
        gpt_cond_latent, speaker_embedding = vixtts.get_conditioning_latents(
            audio_path=[str(p) for p in wav_paths],
            gpt_cond_len=30,
            gpt_cond_chunk_len=6,
            max_ref_length=60,
            sound_norm_refs=True,
        )
    safe_id = _safe_voice_id(trained_voice_id)
    if safe_id:
        out_pt = TRAINED_VOICES_DIR / f"{safe_id}.pt"
        torch.save(
            {
                "gpt_cond_latent": gpt_cond_latent.detach().cpu(),
                "speaker_embedding": speaker_embedding.detach().cpu(),
                "sample_count": len(wav_paths),
                "trained_at": time.time(),
            },
            str(out_pt),
        )
        print(f"[TrainVoice] Da luu ho so giong huan luyen tai: {out_pt} ({len(wav_paths)} mau).")
    return gpt_cond_latent, speaker_embedding


def _load_saved_voice_profile(trained_voice_id: str):
    safe_id = _safe_voice_id(trained_voice_id)
    if not safe_id:
        return None
    pt_path = TRAINED_VOICES_DIR / f"{safe_id}.pt"
    if not pt_path.exists():
        return None
    try:
        data = torch.load(str(pt_path), map_location=DEVICE, weights_only=False)
        return data["gpt_cond_latent"].to(DEVICE), data["speaker_embedding"].to(DEVICE)
    except Exception as exc:
        print(f"[TrainVoice] Khong doc duoc tep {pt_path}: {exc}")
        return None


def _preload_cached_voice_profiles() -> int:
    """Nap truoc toan bo tep speaker latents (.pt) trong trained_voices/ vao RAM cache."""
    loaded_count = 0
    for pt_path in sorted(TRAINED_VOICES_DIR.glob("*.pt")):
        voice_id = pt_path.stem
        cache_key = f"trained:{voice_id}"
        if cache_key in _speaker_cache:
            loaded_count += 1
            continue
        pair = _load_saved_voice_profile(voice_id)
        if pair is not None:
            _speaker_cache[cache_key] = pair
            loaded_count += 1
    if loaded_count > 0:
        print(f"[Warmup] Da nap san {loaded_count} ho so giong (.pt) vao RAM cache.")
    return loaded_count


def _warmup_on_startup():
    """Nap san (warm-up) mo hinh XTTS-v2 va speaker latents .pt ngay khi mo server."""
    global _warmup_in_progress, _warmup_error
    if os.environ.get("VOICE_STUDIO_SKIP_WARMUP", "0") == "1":
        print("[Warmup] Bo qua warm-up theo bien VOICE_STUDIO_SKIP_WARMUP=1.")
        return

    _warmup_in_progress = True
    _warmup_error = None
    t0 = time.time()
    with _synth_lock:
        try:
            _job_state.update(
                {
                    "busy": True,
                    "stage": "loading_model",
                    "message": "Dang nap san mo hinh XTTS-v2 vao RAM (warm-up)...",
                    "startedAt": t0,
                    "lastError": None,
                }
            )
            print(f"[Warmup] Bat dau nap san mo hinh viXTTS tren {DEVICE.upper()}...")
            get_vixtts()
            cached_n = _preload_cached_voice_profiles()
            elapsed = round(time.time() - t0, 1)
            msg = f"San sang: XTTS-v2 va {cached_n} ho so .pt da nap san trong RAM ({elapsed}s)."
            print(f"[Warmup] {msg}")
            _set_job("idle", msg)
        except Exception as exc:
            _warmup_error = str(exc)
            print(f"[Warmup] Canh bao: khong the nap san viXTTS luc khoi dong ({exc}). Se thu lai khi co yeu cau TTS.")
            _set_job("idle", "San sang nhan yeu cau (chua nap san mo hinh).")
        finally:
            _job_state["busy"] = False
            _warmup_in_progress = False


def _run_train_voice_sync(
    voice_id: str,
    samples_payload: List[tuple],
) -> dict:
    with _synth_lock:
        t0 = time.time()
        _job_state.update(
            {
                "busy": True,
                "stage": "converting_audio",
                "message": f"Dang lam sach va chuan hoa {len(samples_payload)} mau giong...",
                "chunkIndex": 0,
                "chunkTotal": len(samples_payload),
                "tokensGenerated": 0,
                "maxTokens": 0,
                "startedAt": t0,
                "lastError": None,
            }
        )
        try:
            with tempfile.TemporaryDirectory() as tmp:
                work_dir = Path(tmp)
                wav_paths: List[Path] = []
                total_duration = 0.0
                for idx, (raw_bytes, fname) in enumerate(samples_payload):
                    wav_p = convert_to_clean_wav_24k(raw_bytes, fname, work_dir, index=idx, studio_clean=True)
                    wav_paths.append(wav_p)
                    try:
                        info = sf.info(str(wav_p))
                        total_duration += float(info.duration)
                    except Exception:
                        pass

                vixtts, _cfg = get_vixtts()
                gpt_cond_latent, speaker_embedding = _extract_and_save_voice_profile(
                    vixtts, wav_paths, trained_voice_id=voice_id
                )
                safe_id = _safe_voice_id(voice_id)
                if safe_id:
                    _speaker_cache[f"trained:{safe_id}"] = (gpt_cond_latent, speaker_embedding)

                elapsed = round(time.time() - t0, 1)
                _set_job("idle", f"Da huan luyen xong ho so giong ({len(wav_paths)} mau, {total_duration:.0f}s).")
                return {
                    "ok": True,
                    "trainedVoiceId": safe_id,
                    "sampleCount": len(wav_paths),
                    "totalDurationSec": round(total_duration, 1),
                    "elapsedSec": elapsed,
                }
        except HTTPException as he:
            _job_state["lastError"] = str(he.detail)
            _set_job("error", str(he.detail))
            raise
        except Exception as exc:
            traceback.print_exc()
            _job_state["lastError"] = str(exc)
            _set_job("error", f"Loi khi huan luyen ho so giong: {exc}")
            raise HTTPException(status_code=500, detail=f"Loi khi huan luyen ho so giong: {exc}")
        finally:
            _job_state["busy"] = False


def _run_synthesis_sync(
    clean_text: str,
    model_name: str,
    language: str,
    clamped_speed: float,
    ref_text: str,
    trained_voice_id: str,
    samples_payload: List[tuple],
) -> bytes:
    with _synth_lock:
        t0 = time.time()
        _job_state.update(
            {
                "busy": True,
                "stage": "converting_audio",
                "message": "Dang chuan bi ho so giong noi...",
                "chunkIndex": 0,
                "chunkTotal": 0,
                "tokensGenerated": 0,
                "maxTokens": 0,
                "startedAt": t0,
                "lastError": None,
            }
        )
        try:
            with tempfile.TemporaryDirectory() as tmp:
                work_dir = Path(tmp)
                out_wav = work_dir / "output.wav"

                if model_name == "f5_tts":
                    if not samples_payload:
                        raise HTTPException(status_code=400, detail="F5-TTS can it nhat 1 tep mau giong.")
                    ref_wav = convert_to_clean_wav_24k(
                        samples_payload[0][0], samples_payload[0][1], work_dir, index=0, studio_clean=True
                    )
                    try:
                        f5 = get_f5()
                    except Exception as exc:
                        raise HTTPException(
                            status_code=400,
                            detail=f"Chua cai dat hoac loi tai F5-TTS ({exc}). Chay: pip install f5-tts",
                        )

                    _set_job("generating_tokens", "Dang tong hop giong doc bang F5-TTS...")
                    f5.infer(
                        ref_file=str(ref_wav),
                        ref_text=ref_text.strip(),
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

                    safe_id = _safe_voice_id(trained_voice_id)
                    cond_pair = None

                    # 1. Uu tien dung ho so giong da huan luyen (.pt) trong RAM hoac tren o cung
                    if safe_id and f"trained:{safe_id}" in _speaker_cache:
                        cond_pair = _speaker_cache[f"trained:{safe_id}"]
                        print(f"[viXTTS] Dung ho so giong da huan luyen trong RAM ({safe_id}).")
                    elif safe_id:
                        loaded = _load_saved_voice_profile(safe_id)
                        if loaded is not None:
                            cond_pair = loaded
                            _speaker_cache[f"trained:{safe_id}"] = loaded
                            print(f"[viXTTS] Da nap ho so giong da huan luyen tu dia ({safe_id}.pt).")

                    # 2. Neu chua huan luyen truoc, lam sach tat ca mau gui len, trich xuat & luu .pt luon
                    if cond_pair is None:
                        if not samples_payload:
                            raise HTTPException(status_code=400, detail="Thieu tep mau giong noi.")
                        hasher = hashlib.sha256()
                        for raw_b, _fn in samples_payload:
                            hasher.update(raw_b)
                        sample_hash = hasher.hexdigest()

                        if sample_hash in _speaker_cache:
                            cond_pair = _speaker_cache[sample_hash]
                            print("[viXTTS] Dung bo nho dem dac trung giong mau.")
                        else:
                            wav_paths = [
                                convert_to_clean_wav_24k(raw_b, fname, work_dir, index=i, studio_clean=True)
                                for i, (raw_b, fname) in enumerate(samples_payload)
                            ]
                            cond_pair = _extract_and_save_voice_profile(
                                vixtts, wav_paths, trained_voice_id=safe_id
                            )
                            if len(_speaker_cache) >= 8:
                                _speaker_cache.clear()
                            _speaker_cache[sample_hash] = cond_pair
                            if safe_id:
                                _speaker_cache[f"trained:{safe_id}"] = cond_pair

                    gpt_cond_latent, speaker_embedding = cond_pair
                    chunks = split_vietnamese_chunks(clean_text, max_chars=90 if DEVICE == "cpu" else 220)
                    wav_segments = []
                    pause_samples = np.zeros(int(24000 * 0.18), dtype=np.float32)
                    gpt_inf = getattr(getattr(vixtts, "gpt", None), "gpt_inference", None)

                    for idx, chunk in enumerate(chunks):
                        dynamic_max = max(65, min(200, int(len(chunk) * 1.9 + 50)))
                        if gpt_inf is not None:
                            gpt_inf._vs_max_tokens = dynamic_max
                            gpt_inf._vs_step_count = 0
                        _set_job(
                            "generating_tokens",
                            f"Dang doc doan {idx + 1}/{len(chunks)} ({DEVICE.upper()})...",
                            chunkIndex=idx + 1,
                            chunkTotal=len(chunks),
                            tokensGenerated=0,
                            maxTokens=dynamic_max,
                        )
                        print(f"[viXTTS] Dang doc doan {idx + 1}/{len(chunks)} (toi da {dynamic_max} token): {chunk}")
                        t_chunk = time.time()
                        with torch.inference_mode():
                            out = vixtts.inference(
                                text=chunk,
                                language=language or "vi",
                                gpt_cond_latent=gpt_cond_latent,
                                speaker_embedding=speaker_embedding,
                                speed=clamped_speed,
                                temperature=0.25,
                                repetition_penalty=5.0,
                                top_k=30,
                                top_p=0.82,
                                num_beams=1,
                            )
                        seg = np.asarray(out["wav"], dtype=np.float32)
                        if seg.size == 0 or not np.isfinite(seg).all():
                            raise RuntimeError("Mo hinh tra ve du lieu am thanh rong hoac khong hop le.")
                        steps_used = getattr(gpt_inf, "_vs_step_count", 0) if gpt_inf is not None else 0
                        print(f"[viXTTS] Xong doan {idx + 1}/{len(chunks)} ({steps_used} token trong {time.time() - t_chunk:.1f}s).")
                        wav_segments.append(seg)
                        if idx < len(chunks) - 1:
                            wav_segments.append(pause_samples)

                    _set_job("writing_wav", "Dang dong goi tep am thanh WAV...")
                    full_wav = np.concatenate(wav_segments) if wav_segments else np.zeros(2400, dtype=np.float32)
                    sf.write(str(out_wav), full_wav, 24000)

                if not out_wav.exists():
                    raise HTTPException(status_code=500, detail="Mo hinh khong tao ra tep am thanh.")

                wav_bytes = out_wav.read_bytes()
                print(f"[TTS] Hoan thanh sau {time.time() - t0:.1f}s! Kich thuoc file WAV: {len(wav_bytes)} bytes.")
                _set_job("idle", "Hoan thanh tao am thanh.")
                return wav_bytes
        except HTTPException as he:
            _job_state["lastError"] = str(he.detail)
            _set_job("error", str(he.detail))
            raise
        except Exception as exc:
            traceback.print_exc()
            _job_state["lastError"] = str(exc)
            _set_job("error", f"Loi khi tong hop giong doc tren may Local: {exc}")
            raise HTTPException(
                status_code=500,
                detail=f"Loi khi tong hop giong doc tren may Local: {exc}",
            )
        finally:
            _job_state["busy"] = False


@app.get("/health")
def health():
    models = detect_available_models()
    gpu_name = torch.cuda.get_device_name(0) if DEVICE == "cuda" else DEVICE.upper()
    trained_ids = [p.stem for p in TRAINED_VOICES_DIR.glob("*.pt")]
    return JSONResponse(
        content={
            "ok": True,
            "version": "1.5.2",
            "device": gpu_name,
            "ffmpegAvailable": bool(shutil.which("ffmpeg")),
            "models": models,
            "trainedVoices": trained_ids,
            "modelLoaded": _vixtts_bundle is not None,
            "warmingUp": bool(_warmup_in_progress),
            "cachedSpeakers": len(_speaker_cache),
            "busy": bool(_job_state["busy"]),
        },
        headers=CORS_HEADERS,
    )


@app.get("/status")
def status():
    elapsed = round(time.time() - _job_state["startedAt"], 1) if _job_state["busy"] and _job_state["startedAt"] else 0.0
    return JSONResponse(
        content={
            "busy": bool(_job_state["busy"]),
            "stage": _job_state["stage"],
            "message": _job_state["message"],
            "chunkIndex": _job_state["chunkIndex"],
            "chunkTotal": _job_state["chunkTotal"],
            "tokensGenerated": _job_state["tokensGenerated"],
            "maxTokens": _job_state["maxTokens"],
            "elapsedSec": elapsed,
            "startedAt": _job_state["startedAt"],
            "modelLoaded": _vixtts_bundle is not None,
            "warmingUp": bool(_warmup_in_progress),
            "lastError": _job_state["lastError"],
        },
        headers=CORS_HEADERS,
    )


@app.post("/train-voice")
async def train_voice_local(
    voice_id: str = Form(...),
    speaker_wav: List[UploadFile] = File(...),
):
    samples_payload = []
    for f in speaker_wav:
        data = await f.read()
        if data:
            samples_payload.append((data, f.filename or "sample.webm"))
    if not samples_payload:
        raise HTTPException(status_code=400, detail="Can it nhat 1 tep mau am thanh de huan luyen ho so giong.")

    print(f"[TrainVoice] Bat dau huan luyen ho so giong '{voice_id}' tu {len(samples_payload)} mau...")
    result = await asyncio.to_thread(_run_train_voice_sync, voice_id, samples_payload)
    return JSONResponse(content=result, headers=CORS_HEADERS)


@app.post("/tts")
async def synthesize_local(
    text: str = Form(...),
    model: str = Form("xtts_v2"),
    language: str = Form("vi"),
    speed: float = Form(1.0),
    ref_text: Optional[str] = Form(""),
    trained_voice_id: Optional[str] = Form(""),
    speaker_wav: Optional[List[UploadFile]] = File(None),
):
    clean_text = text.strip()
    if not clean_text:
        raise HTTPException(status_code=400, detail="Thieu noi dung van ban can doc.")

    samples_payload = []
    if speaker_wav:
        for f in speaker_wav:
            data = await f.read()
            if data:
                samples_payload.append((data, f.filename or "sample.webm"))

    # Xoa trang thai loi cu truoc khi dua tac vu moi vao hang doi (tranh polling bat nham loi cu)
    if not _job_state["busy"]:
        _job_state["lastError"] = None
        _job_state["stage"] = "queued"
        _job_state["message"] = "Dang tiep nhan yeu cau tao am thanh..."
        _job_state["startedAt"] = time.time()

    clamped_speed = max(0.7, min(1.2, float(speed)))
    print(f"[TTS] Nhan yeu cau ({model}) cho {len(clean_text)} ky tu ({len(samples_payload)} mau)...")

    wav_bytes = await asyncio.to_thread(
        _run_synthesis_sync,
        clean_text,
        model,
        language,
        clamped_speed,
        ref_text or "",
        trained_voice_id or "",
        samples_payload,
    )
    return Response(content=wav_bytes, media_type="audio/wav", headers=CORS_HEADERS)


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("VOICE_STUDIO_PORT", "8765"))
    print(f"Voice Studio Local AI Server v1.5.2 (Warm-up + CPU Turbo + CORS/PNA) dang chay tai http://127.0.0.1:{port} (Thiet bi: {DEVICE})")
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
