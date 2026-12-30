"""Wispr Flow speech-to-text backend (cloud, context-aware dictation).

Requires a Wispr Flow API key (``WISPR_FLOW_API_KEY``). The REST endpoint only
accepts 16 kHz mono 16-bit WAV, so other uploaded formats are normalized with
ffmpeg when available (or a small WAV-only fallback).
"""

from __future__ import annotations

import base64
import io
import os
import re
import shutil
import subprocess
import wave
from typing import List, Optional, Tuple

import httpx

from openjarvis.core.registry import SpeechRegistry
from openjarvis.speech._stubs import Segment, SpeechBackend, TranscriptionResult

_WISPR_API_URL = "https://platform-api.wisprflow.ai/api/v1/dash/api"
_TARGET_SAMPLE_RATE = 16000
_MAX_AUDIO_BYTES = 25 * 1024 * 1024
_MAX_HOTWORDS = 100
_FFMPEG_TIMEOUT_SECONDS = 60


def _normalize_api_key(value: str) -> str:
    key = value.strip()
    if any(not 33 <= ord(char) <= 126 for char in key):
        raise ValueError("Wispr Flow API key contains unsupported characters")
    return key


def _ffmpeg_executable() -> Optional[str]:
    found = shutil.which("ffmpeg")
    if found:
        return found
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return None


def _wav_info(audio: bytes) -> Optional[Tuple[int, int, int]]:
    try:
        with wave.open(io.BytesIO(audio), "rb") as wf:
            return wf.getframerate(), wf.getnchannels(), wf.getsampwidth()
    except (wave.Error, EOFError, ValueError):
        return None


def _is_target_wav(audio: bytes) -> bool:
    info = _wav_info(audio)
    return info == (_TARGET_SAMPLE_RATE, 1, 2)


def _pcm_to_wav(pcm: bytes, sample_rate: int = _TARGET_SAMPLE_RATE) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm)
    return buf.getvalue()


def _convert_wav_without_ffmpeg(audio: bytes) -> bytes:
    """Normalize a 16-bit PCM WAV to 16 kHz mono without external binaries."""
    try:
        with wave.open(io.BytesIO(audio), "rb") as wf:
            channels = wf.getnchannels()
            sample_rate = wf.getframerate()
            sampwidth = wf.getsampwidth()
            frames = wf.readframes(wf.getnframes())
    except (wave.Error, EOFError, ValueError) as exc:
        raise RuntimeError("Audio conversion failed (invalid WAV)") from exc

    if sampwidth != 2:
        raise RuntimeError(
            "ffmpeg is required to transcribe non-16-bit WAV audio with Wispr Flow"
        )

    try:
        import numpy as np
    except ImportError as exc:
        raise RuntimeError(
            "ffmpeg is required to resample this audio for Wispr Flow"
        ) from exc

    samples = np.frombuffer(frames, dtype="<i2").astype(np.float32)
    if channels > 1:
        usable = (len(samples) // channels) * channels
        samples = samples[:usable].reshape(-1, channels).mean(axis=1)
    if sample_rate != _TARGET_SAMPLE_RATE and len(samples) > 1:
        target_len = max(1, round(len(samples) * _TARGET_SAMPLE_RATE / sample_rate))
        samples = np.interp(
            np.linspace(0, len(samples) - 1, target_len),
            np.arange(len(samples)),
            samples,
        )
    pcm = np.clip(np.rint(samples), -32768, 32767).astype("<i2").tobytes()
    return _pcm_to_wav(pcm)


def _to_wispr_wav(audio: bytes, fmt: str) -> bytes:
    """Return 16 kHz mono 16-bit WAV bytes for the Wispr Flow API."""
    if not audio:
        raise ValueError("No audio data provided")
    if _is_target_wav(audio):
        return audio

    ffmpeg = _ffmpeg_executable()
    if ffmpeg:
        command = [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            "pipe:0",
            "-ac",
            "1",
            "-ar",
            str(_TARGET_SAMPLE_RATE),
            "-sample_fmt",
            "s16",
            "-f",
            "wav",
            "pipe:1",
        ]
        try:
            result = subprocess.run(
                command,
                input=audio,
                capture_output=True,
                timeout=_FFMPEG_TIMEOUT_SECONDS,
                check=False,
            )
        except (OSError, subprocess.SubprocessError) as exc:
            raise RuntimeError(
                f"Audio conversion failed ({type(exc).__name__})"
            ) from None
        if result.returncode != 0 or not _is_target_wav(result.stdout):
            raise RuntimeError("Audio conversion failed (ffmpeg)")
        return result.stdout

    ext = fmt.lstrip(".").lower()
    if ext == "wav" or audio[:4] == b"RIFF":
        return _convert_wav_without_ffmpeg(audio)
    raise RuntimeError(
        f"ffmpeg is required to transcribe {ext or 'this'} audio with Wispr Flow"
    )


def _normalize_language(language: Optional[str]) -> Optional[str]:
    if not language:
        return None
    primary = language.strip().replace("_", "-").split("-")[0].lower()
    if len(primary) == 2 and primary.isalpha():
        return primary
    return None


def _hotword_list(hotwords: Optional[str]) -> List[str]:
    words = [w.strip() for w in re.split(r"[,;\n]+", hotwords or "") if w.strip()]
    return list(dict.fromkeys(words))[:_MAX_HOTWORDS]


def _duration_seconds(wav_audio: bytes) -> float:
    try:
        with wave.open(io.BytesIO(wav_audio), "rb") as wf:
            rate = wf.getframerate()
            return wf.getnframes() / float(rate) if rate else 0.0
    except (wave.Error, EOFError, ValueError):
        return 0.0


@SpeechRegistry.register("wispr-flow")
class WisprFlowSpeechBackend(SpeechBackend):
    """Cloud speech-to-text using Wispr Flow's context-aware transcription API."""

    backend_id = "wispr-flow"
    supports_hotwords = True

    def __init__(self, *, api_key: str = "") -> None:
        self._api_key = _normalize_api_key(
            api_key or os.environ.get("WISPR_FLOW_API_KEY", "")
        )
        self._last_error: Optional[str] = None

    def transcribe(
        self,
        audio: bytes,
        *,
        format: str = "wav",
        language: Optional[str] = None,
        hotwords: Optional[str] = None,
    ) -> TranscriptionResult:
        """Transcribe audio bytes using Wispr Flow."""
        key = _normalize_api_key(self._api_key)
        if not key:
            raise RuntimeError("WISPR_FLOW_API_KEY not set")

        wav_audio = _to_wispr_wav(audio, format)
        if len(wav_audio) > _MAX_AUDIO_BYTES:
            raise RuntimeError("Audio exceeds Wispr Flow 25MB limit")

        context: dict = {"app": {"name": "AEVORA", "type": "ai"}}
        words = _hotword_list(hotwords)
        if words:
            context["dictionary_context"] = words
        payload: dict = {
            "audio": base64.b64encode(wav_audio).decode("ascii"),
            "context": context,
        }
        lang = _normalize_language(language)
        if lang:
            payload["language"] = [lang]

        try:
            response = httpx.post(
                _WISPR_API_URL,
                headers={
                    "Authorization": f"Bearer {key}",
                    "Content-Type": "application/json",
                },
                json=payload,
                timeout=180.0,
            )
            response.raise_for_status()
            data = response.json()
            if not isinstance(data, dict) or not isinstance(data.get("text"), str):
                raise ValueError("Invalid transcription response")
        except httpx.HTTPStatusError as exc:
            self._last_error = (
                f"Wispr Flow request failed (HTTP {exc.response.status_code})"
            )
            raise RuntimeError(self._last_error) from None
        except Exception as exc:
            self._last_error = f"Wispr Flow request failed ({type(exc).__name__})"
            raise RuntimeError(self._last_error) from None

        self._last_error = None
        text = data["text"].strip()
        duration = _duration_seconds(wav_audio)
        detected = data.get("detected_language")
        segments = (
            [Segment(text=text, start=0.0, end=duration, confidence=None)]
            if text
            else []
        )
        return TranscriptionResult(
            text=text,
            language=detected if isinstance(detected, str) else lang,
            confidence=None,
            duration_seconds=duration,
            segments=segments,
        )

    def health(self) -> bool:
        return bool(self._api_key)

    def last_error(self) -> Optional[str]:
        return self._last_error

    def supported_formats(self) -> List[str]:
        return ["wav", "mp3", "m4a", "ogg", "flac", "webm"]
