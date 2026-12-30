"""Tests for the Wispr Flow speech-to-text backend."""

from __future__ import annotations

import base64
import io
import struct
import wave
from unittest.mock import MagicMock, call, patch

import httpx
import pytest

from openjarvis.core.config import JarvisConfig
from openjarvis.core.registry import SpeechRegistry
from openjarvis.speech import wispr_flow
from openjarvis.speech.wispr_flow import (
    WisprFlowSpeechBackend,
    _normalize_api_key,
    _to_wispr_wav,
)

_KEY = "wk_" + "a" * 40


@pytest.fixture(autouse=True)
def _register_wispr():
    if not SpeechRegistry.contains("wispr-flow"):
        SpeechRegistry.register_value("wispr-flow", WisprFlowSpeechBackend)


def _wav_bytes(
    *, sample_rate: int = 16000, channels: int = 1, seconds: float = 1.0
) -> bytes:
    frames = int(sample_rate * seconds)
    samples = [int(10000 * ((i % 100) / 100 - 0.5)) for i in range(frames * channels)]
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(b"".join(struct.pack("<h", s) for s in samples))
    return buf.getvalue()


def _response(payload: dict, status_code: int = 200) -> MagicMock:
    response = MagicMock()
    response.status_code = status_code
    response.json.return_value = payload
    if status_code >= 400:
        request = httpx.Request("POST", wispr_flow._WISPR_API_URL)
        response.raise_for_status.side_effect = httpx.HTTPStatusError(
            "provider error with secret body", request=request, response=response
        )
    else:
        response.raise_for_status.return_value = None
    return response


def test_wispr_flow_registers():
    assert SpeechRegistry.contains("wispr-flow")


def test_normalize_api_key_rejects_control_characters():
    with pytest.raises(ValueError, match="unsupported characters"):
        _normalize_api_key(" wk_bad\nkey ")
    assert _normalize_api_key(f"  {_KEY}\t") == _KEY


def test_missing_key_is_unavailable(monkeypatch):
    monkeypatch.delenv("WISPR_FLOW_API_KEY", raising=False)
    backend = WisprFlowSpeechBackend()
    assert backend.health() is False
    with pytest.raises(RuntimeError, match="WISPR_FLOW_API_KEY not set"):
        backend.transcribe(_wav_bytes())


def test_transcribe_sends_context_and_returns_result():
    wav = _wav_bytes(seconds=1.5)
    response = _response(
        {
            "id": "abc",
            "text": "  Hello Wispr  ",
            "detected_language": "en",
            "total_time": 120,
        }
    )
    backend = WisprFlowSpeechBackend(api_key=f" {_KEY}\n")

    with patch.object(wispr_flow.httpx, "post", return_value=response) as post:
        result = backend.transcribe(
            wav,
            format="wav",
            language="en-US",
            hotwords="AEVORA, OpenJarvis; AEVORA",
        )

    assert result.text == "Hello Wispr"
    assert result.language == "en"
    assert result.duration_seconds == pytest.approx(1.5)
    assert len(result.segments) == 1
    assert result.segments[0].text == "Hello Wispr"
    assert result.segments[0].end == pytest.approx(1.5)

    args, kwargs = post.call_args
    assert args[0] == wispr_flow._WISPR_API_URL
    assert kwargs["headers"]["Authorization"] == f"Bearer {_KEY}"
    payload = kwargs["json"]
    assert payload["language"] == ["en"]
    assert payload["context"]["app"] == {"name": "AEVORA", "type": "ai"}
    assert payload["context"]["dictionary_context"] == ["AEVORA", "OpenJarvis"]
    assert base64.b64decode(payload["audio"]) == wav


def test_language_autodetect_omits_language_field():
    response = _response({"text": "Hola", "detected_language": "es"})
    backend = WisprFlowSpeechBackend(api_key=_KEY)
    with patch.object(wispr_flow.httpx, "post", return_value=response) as post:
        result = backend.transcribe(_wav_bytes(), language="not-a-code")
    payload = post.call_args.kwargs["json"]
    assert "language" not in payload
    assert "context" in payload
    assert result.language == "es"


def test_http_error_is_sanitized():
    response = _response({"detail": f"bad token {_KEY}"}, status_code=401)
    backend = WisprFlowSpeechBackend(api_key=_KEY)
    with patch.object(wispr_flow.httpx, "post", return_value=response):
        with pytest.raises(RuntimeError) as excinfo:
            backend.transcribe(_wav_bytes())
    assert str(excinfo.value) == "Wispr Flow request failed (HTTP 401)"
    assert _KEY not in str(excinfo.value)
    assert excinfo.value.__cause__ is None
    assert backend.last_error() == "Wispr Flow request failed (HTTP 401)"


def test_invalid_response_payload_is_rejected():
    response = _response({"error": "unexpected"})
    backend = WisprFlowSpeechBackend(api_key=_KEY)
    with patch.object(wispr_flow.httpx, "post", return_value=response):
        expected = r"Wispr Flow request failed \(ValueError\)"
        with pytest.raises(RuntimeError, match=expected):
            backend.transcribe(_wav_bytes())


def test_non_target_wav_requires_ffmpeg_or_resamples(monkeypatch):
    audio = _wav_bytes(sample_rate=8000, channels=2, seconds=0.5)
    monkeypatch.setattr(wispr_flow, "_ffmpeg_executable", lambda: None)
    converted = _to_wispr_wav(audio, "wav")
    assert wispr_flow._wav_info(converted) == (16000, 1, 2)
    with wave.open(io.BytesIO(converted), "rb") as wf:
        assert wf.getnframes() == pytest.approx(8000, abs=2)

    monkeypatch.setattr(wispr_flow, "_ffmpeg_executable", lambda: None)
    with pytest.raises(RuntimeError, match="ffmpeg is required"):
        _to_wispr_wav(b"not audio", "webm")


def test_auto_discovery_prefers_wispr_when_key_is_set(monkeypatch):
    monkeypatch.setenv("WISPR_FLOW_API_KEY", _KEY)
    config = JarvisConfig()
    config.speech.backend = "auto"
    healthy = MagicMock(backend_id="wispr-flow")
    healthy.health.return_value = True
    with patch(
        "openjarvis.speech._discovery._create_backend", return_value=healthy
    ) as create:
        from openjarvis.speech._discovery import get_speech_backend

        assert get_speech_backend(config) is healthy
    assert create.call_args_list == [call("wispr-flow", config)]


def test_explicit_wispr_backend_does_not_need_network(monkeypatch):
    monkeypatch.setenv("WISPR_FLOW_API_KEY", _KEY)
    config = JarvisConfig()
    config.speech.backend = "wispr-flow"
    from openjarvis.speech._discovery import get_speech_backend

    backend = get_speech_backend(config)
    assert backend is not None
    assert backend.backend_id == "wispr-flow"
    assert backend.health() is True
