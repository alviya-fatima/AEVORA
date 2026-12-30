"""Grok CLI inference engine.

Uses the locally installed ``grok`` command (xAI Grok CLI) as an inference
backend. This lets AEVORA answer through a logged-in Grok CLI without any API
key configuration, and streams partial responses using Grok's
``stream-json`` output mode.

The CLI is invoked in a temporary working directory so it does not pick up
unrelated repository context, and with subagents, planning and web search
disabled unless explicitly configured. Failures are surfaced with sanitized
messages so credentials or environment details never leak into API responses.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import shutil
import subprocess
import sys
import tempfile
from collections.abc import AsyncIterator, Sequence
from pathlib import Path
from typing import Any, Dict, List

from openjarvis.core.registry import EngineRegistry
from openjarvis.core.types import Message, Role
from openjarvis.engine._base import (
    EngineConnectionError,
    InferenceEngine,
    looks_like_context_length_error,
)

logger = logging.getLogger(__name__)

DEFAULT_GROK_MODEL = "grok-4.7"
_ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
_MODEL_RE = re.compile(r"^[A-Za-z0-9._:/-]+$")
_MAX_ERROR_CHARS = 400
_BEARER_RE = re.compile(r"(?i)\b(bearer\s+)[A-Za-z0-9._~+/=-]{8,}")
_KEY_RE = re.compile(r"\b(?:sk-|xai-|sm-|gsk_|ghp_|AIza)[A-Za-z0-9._-]{8,}\b")
_ENV_SECRET_RE = re.compile(
    r"\b([A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD))\s*([=:])\s*(\S+)"
)


def find_grok_cli() -> str | None:
    """Locate the Grok CLI executable, or return ``None`` if absent."""
    configured = os.environ.get("GROK_CLI_PATH", "").strip()
    if configured:
        candidate = Path(configured).expanduser()
        if candidate.is_file():
            return str(candidate)
    found = shutil.which("grok")
    if found:
        return found
    if sys.platform == "win32":
        exe_names = ("grok.exe", "grok.cmd", "grok.bat", "grok")
    else:
        exe_names = ("grok",)
    for base in (Path.home() / ".grok" / "bin", Path.home() / ".local" / "bin"):
        for name in exe_names:
            candidate = base / name
            if candidate.is_file():
                return str(candidate)
    return None


def _redact_secrets(text: str) -> str:
    text = _BEARER_RE.sub(r"\1[redacted]", text)
    text = _KEY_RE.sub("[redacted]", text)
    return _ENV_SECRET_RE.sub(r"\1\2[redacted]", text)


def _sanitize_error(text: str) -> str:
    cleaned = _redact_secrets(_ANSI_RE.sub("", text or "")).strip()
    if not cleaned:
        return "Grok CLI returned no output"
    lines = [line.strip() for line in cleaned.splitlines() if line.strip()]
    return " ".join(lines)[:_MAX_ERROR_CHARS]


def _embedded_json_obj(text: str) -> dict[str, Any] | None:
    start = text.find("{")
    end = text.rfind("}")
    if start == -1 or end <= start:
        return None
    try:
        value = json.loads(text[start : end + 1])
    except json.JSONDecodeError:
        return None
    return value if isinstance(value, dict) else None


def _error_message_from_obj(value: Any, depth: int = 0) -> str:
    if depth > 3 or not isinstance(value, dict):
        return ""
    for key in ("message", "error", "result", "detail"):
        nested = value.get(key)
        if isinstance(nested, dict):
            message = _error_message_from_obj(nested, depth + 1)
            if message:
                return message
        elif isinstance(nested, str) and nested.strip():
            text = nested.strip()
            embedded = _embedded_json_obj(text)
            if embedded is not None:
                message = _error_message_from_obj(embedded, depth + 1)
                if message:
                    return message
            return text
    return ""


def _extract_error_message(text: str) -> str:
    if not text:
        return ""
    for line in text.splitlines():
        candidate = line.strip()
        if not candidate.startswith("{"):
            continue
        try:
            payload = json.loads(candidate)
        except json.JSONDecodeError:
            continue
        if isinstance(payload, dict):
            message = _error_message_from_obj(payload)
            if message:
                return message
    embedded = _embedded_json_obj(text)
    if embedded is not None:
        return _error_message_from_obj(embedded)
    return ""


def _message_text(message: Message) -> str:
    text = message.content
    if text is None:
        text = getattr(message, "text", "") or ""
    return str(text)


def _build_prompt(messages: Sequence[Message]) -> str:
    """Render chat messages as a single prompt for the Grok CLI."""
    system_parts: List[str] = []
    conversation: List[str] = []
    for message in messages:
        content = _message_text(message).strip()
        if not content:
            continue
        role = message.role
        if role == Role.SYSTEM:
            system_parts.append(content)
        elif role == Role.USER:
            conversation.append(f"User:\n{content}")
        elif role == Role.ASSISTANT:
            conversation.append(f"Assistant:\n{content}")
        elif role == Role.TOOL:
            label = message.name or "tool"
            conversation.append(f"Tool result ({label}):\n{content}")
    parts: List[str] = []
    if system_parts:
        parts.append("System instructions:\n" + "\n\n".join(system_parts))
    if conversation:
        parts.append("Conversation:\n" + "\n\n".join(conversation))
        parts.append("Reply to the latest user message as the assistant.")
    if not parts:
        return "Reply with a short greeting."
    return "\n\n".join(parts)


def _extract_content_text(message_obj: Any) -> str:
    if not isinstance(message_obj, dict):
        return ""
    content = message_obj.get("content")
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    chunks: List[str] = []
    for block in content:
        if isinstance(block, dict) and block.get("type") == "text":
            text = block.get("text")
            if isinstance(text, str):
                chunks.append(text)
    return "".join(chunks)


def _usage_from_result(event: dict[str, Any]) -> Dict[str, int]:
    raw = event.get("usage")
    if not isinstance(raw, dict):
        return {}
    mapping = {
        "inputTokens": "prompt_tokens",
        "outputTokens": "completion_tokens",
        "totalTokens": "total_tokens",
        "cacheReadTokens": "cache_read_tokens",
        "reasoningTokens": "reasoning_tokens",
    }
    usage: Dict[str, int] = {}
    for source, target in mapping.items():
        value = raw.get(source)
        if isinstance(value, (int, float)):
            usage[target] = int(value)
    if "total_tokens" not in usage:
        prompt = usage.get("prompt_tokens", 0)
        completion = usage.get("completion_tokens", 0)
        if prompt or completion:
            usage["total_tokens"] = prompt + completion
    return usage


def _creation_flags() -> int:
    if sys.platform == "win32" and hasattr(subprocess, "CREATE_NO_WINDOW"):
        return int(subprocess.CREATE_NO_WINDOW)
    return 0


@EngineRegistry.register("grok")
class GrokCliEngine(InferenceEngine):
    """Inference via the locally installed Grok CLI (headless mode)."""

    engine_id = "grok"
    is_cloud = True

    def __init__(
        self,
        *,
        binary: str | None = None,
        model: str | None = None,
        timeout: float = 180.0,
        cwd: str | None = None,
    ) -> None:
        self._binary = binary
        raw_model = model or os.environ.get("GROK_CLI_MODEL", "") or DEFAULT_GROK_MODEL
        self._model = raw_model.strip()
        self._timeout = float(timeout)
        self._cwd = cwd or os.environ.get("GROK_CLI_CWD", "")
        self._last_stream_usage: Dict[str, int] = {}
        self._last_model: str = ""
        self._binary_checked = False
        self._binary_ok = False

    # -- discovery ----------------------------------------------------------

    def _resolve_binary(self) -> str | None:
        if self._binary:
            return self._binary if Path(self._binary).is_file() else None
        self._binary = find_grok_cli()
        return self._binary

    def health(self) -> bool:
        binary = self._resolve_binary()
        if not binary:
            return False
        try:
            proc = subprocess.run(
                [binary, "--version"],
                capture_output=True,
                text=True,
                timeout=8,
                creationflags=_creation_flags(),
            )
        except (OSError, subprocess.SubprocessError) as exc:
            logger.debug("Grok CLI health check failed: %s", exc)
            return False
        return proc.returncode == 0

    def list_models(self) -> List[str]:
        return [self._model]

    def can_serve(self, model: str) -> bool:
        model = (model or "").strip()
        if not model:
            return True
        lowered = model.lower()
        if lowered in {"grok", "grok-cli"}:
            return True
        return lowered == self._model.lower() or lowered.startswith("grok-")

    # -- request plumbing ---------------------------------------------------

    def _command_args(
        self,
        prompt_file: str,
        *,
        model: str,
        output_format: str,
        streaming: bool,
    ) -> List[str]:
        binary = self._resolve_binary()
        if not binary:
            raise EngineConnectionError(
                "Grok CLI is not installed (install grok or set GROK_CLI_PATH)"
            )
        args = [
            binary,
            "--prompt-file",
            prompt_file,
            "--output-format",
            output_format,
            "--no-memory",
            "--no-plan",
            "--no-subagents",
            "--disable-web-search",
            "--permission-mode",
            "dontAsk",
        ]
        requested_model = (model or "").strip()
        chosen = requested_model or self._model
        generic = chosen.lower() in {"grok", "grok-cli"}
        if chosen and not generic and _MODEL_RE.match(chosen):
            args.extend(["--model", chosen])
        if streaming:
            args.append("--include-partial-messages")
        return args

    def _temp_context(self, prompt: str) -> tuple[str, str, str]:
        tmpdir = tempfile.mkdtemp(prefix="aevora-grok-")
        prompt_file = os.path.join(tmpdir, "prompt.txt")
        with open(prompt_file, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(prompt)
        workdir = self._cwd or tmpdir
        return tmpdir, prompt_file, workdir

    @staticmethod
    def _cleanup(path: str) -> None:
        try:
            shutil.rmtree(path, ignore_errors=True)
        except OSError:
            pass

    def _raise_for_failure(self, stdout: str, stderr: str, returncode: int) -> None:
        raw_detail = stderr.strip() or stdout.strip()
        detail = (
            _extract_error_message(stdout)
            or _extract_error_message(stderr)
            or raw_detail
        )
        message = _sanitize_error(detail)
        if looks_like_context_length_error(
            raw_detail
        ) or looks_like_context_length_error(detail):
            raise EngineConnectionError(f"Grok CLI context length exceeded: {message}")
        raise EngineConnectionError(f"Grok CLI failed (exit {returncode}): {message}")

    # -- synchronous completion --------------------------------------------

    def generate(
        self,
        messages: Sequence[Message],
        *,
        model: str,
        temperature: float = 0.7,
        max_tokens: int = 1024,
        **kwargs: Any,
    ) -> Dict[str, Any]:
        del temperature, max_tokens, kwargs
        prompt = _build_prompt(messages)
        tmpdir, prompt_file, workdir = self._temp_context(prompt)
        naive_model = (model or "").strip() or self._model
        args = self._command_args(
            prompt_file,
            model=model,
            output_format="json",
            streaming=False,
        )
        try:
            proc = subprocess.run(
                args,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=self._timeout,
                cwd=workdir,
                creationflags=_creation_flags(),
            )
        except subprocess.TimeoutExpired as exc:
            raise EngineConnectionError(
                f"Grok CLI timed out after {int(self._timeout)}s"
            ) from exc
        except OSError as exc:
            raise EngineConnectionError(
                f"Could not start Grok CLI: {type(exc).__name__}"
            ) from exc
        finally:
            self._cleanup(tmpdir)
        if proc.returncode != 0:
            self._raise_for_failure(
                proc.stdout or "", proc.stderr or "", proc.returncode
            )

        raw = (proc.stdout or "").strip()
        content = ""
        usage: Dict[str, int] = {}
        reported_model = naive_model
        if raw:
            try:
                payload = json.loads(raw)
            except json.JSONDecodeError:
                payload = None
            if isinstance(payload, dict):
                result_value = payload.get("result")
                if isinstance(result_value, str):
                    content = result_value
                else:
                    content = _extract_content_text(payload.get("message"))
                usage = _usage_from_result(payload)
                reported = payload.get("model")
                if isinstance(reported, str) and reported:
                    reported_model = reported
            else:
                content = raw
        if not content.strip():
            raise EngineConnectionError("Grok CLI returned an empty response")
        empty_usage = {
            "prompt_tokens": 0,
            "completion_tokens": 0,
            "total_tokens": 0,
        }
        return {
            "content": content,
            "usage": usage or empty_usage,
            "model": reported_model,
            "finish_reason": "stop",
        }

    # -- streaming completion ----------------------------------------------

    async def stream(
        self,
        messages: Sequence[Message],
        *,
        model: str,
        temperature: float = 0.7,
        max_tokens: int = 1024,
        **kwargs: Any,
    ) -> AsyncIterator[str]:
        del temperature, max_tokens, kwargs
        prompt = _build_prompt(messages)
        tmpdir, prompt_file, workdir = self._temp_context(prompt)
        args = self._command_args(
            prompt_file,
            model=model,
            output_format="stream-json",
            streaming=True,
        )
        self._last_stream_usage = {}
        proc: asyncio.subprocess.Process | None = None
        stderr_task: asyncio.Task[None] | None = None
        stderr_chunks: List[str] = []
        yielded = False
        final_text = ""
        error_detail = ""
        result_payload: dict[str, Any] | None = None
        try:
            try:
                proc = await asyncio.create_subprocess_exec(
                    *args,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.PIPE,
                    cwd=workdir,
                    creationflags=_creation_flags(),
                )
            except OSError as exc:
                raise EngineConnectionError(
                    f"Could not start Grok CLI: {type(exc).__name__}"
                ) from exc

            async def _drain_stderr() -> None:
                if proc is None or proc.stderr is None:
                    return
                while True:
                    chunk = await proc.stderr.readline()
                    if not chunk:
                        break
                    stderr_chunks.append(chunk.decode("utf-8", errors="replace"))
                    if sum(len(c) for c in stderr_chunks) > 8192:
                        del stderr_chunks[:-4]

            stderr_task = asyncio.create_task(_drain_stderr())
            assert proc.stdout is not None
            while True:
                try:
                    raw_line = await asyncio.wait_for(
                        proc.stdout.readline(), timeout=self._timeout
                    )
                except asyncio.TimeoutError as exc:
                    raise EngineConnectionError(
                        f"Grok CLI timed out after {int(self._timeout)}s"
                    ) from exc
                if not raw_line:
                    break
                line = raw_line.decode("utf-8", errors="replace").strip()
                if not line:
                    continue
                try:
                    event = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if not isinstance(event, dict):
                    continue
                etype = event.get("type")
                if etype == "system":
                    reported = event.get("model")
                    if isinstance(reported, str) and reported:
                        self._last_model = reported
                elif etype == "error":
                    error_detail = _error_message_from_obj(event) or str(
                        event.get("message") or ""
                    )
                elif etype == "assistant":
                    text = _extract_content_text(event.get("message"))
                    if not text:
                        continue
                    if event.get("timestamp_ms") is not None:
                        yielded = True
                        yield text
                    else:
                        final_text = text
                elif etype == "result":
                    result_payload = event
                    value = event.get("result")
                    if isinstance(value, str):
                        final_text = value
                    reported = event.get("model")
                    if isinstance(reported, str) and reported:
                        self._last_model = reported
                    usage = _usage_from_result(event)
                    if usage:
                        self._last_stream_usage = usage

            returncode = await proc.wait()
            await stderr_task
            stderr_text = "".join(stderr_chunks).strip()
            if returncode != 0:
                self._raise_for_failure(error_detail, stderr_text, returncode)
            if error_detail:
                raise EngineConnectionError(
                    f"Grok CLI error: {_sanitize_error(error_detail)}"
                )
            if isinstance(result_payload, dict) and result_payload.get("is_error"):
                detail = (
                    _error_message_from_obj(result_payload)
                    or result_payload.get("result")
                    or stderr_text
                )
                raise EngineConnectionError(
                    f"Grok CLI error: {_sanitize_error(str(detail or ''))}"
                )
            if not yielded:
                if final_text:
                    yield final_text
                else:
                    raise EngineConnectionError("Grok CLI returned an empty response")
        finally:
            if proc is not None and proc.returncode is None:
                try:
                    proc.kill()
                    await proc.wait()
                except ProcessLookupError:
                    pass
                except Exception:  # noqa: BLE001 - cleanup is best-effort
                    pass
            if stderr_task is not None and not stderr_task.done():
                stderr_task.cancel()
                try:
                    await stderr_task
                except (asyncio.CancelledError, Exception):
                    pass
            self._cleanup(tmpdir)


__all__ = ["DEFAULT_GROK_MODEL", "GrokCliEngine", "find_grok_cli"]
