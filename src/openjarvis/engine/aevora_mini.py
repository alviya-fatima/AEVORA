"""AEVORA Mini: a tiny local character-level transformer engine.

The model is trained from scratch on the AEVORA project corpus by
``scripts/train_aevora_mini.py``. Inference uses NumPy only; no PyTorch,
network access, or external model server is required.
"""

from __future__ import annotations

import asyncio
import json
import math
import os
from collections.abc import AsyncIterator, Iterator, Sequence
from pathlib import Path
from typing import Any, Dict, List

import numpy as np

from openjarvis.core.registry import EngineRegistry
from openjarvis.core.types import Message
from openjarvis.engine._base import EngineConnectionError, InferenceEngine

USER_MARK = "\x01"
ASSISTANT_MARK = "\x02"
END_MARK = "\x03"

DEFAULT_WEIGHTS = Path(__file__).with_name("aevora_mini_weights.npz")
_MODEL_ALIASES = {"aevora-mini", "aevora", "aevora-mini-1"}
_MAX_NEW_CHARS = 256


def _gelu(x: np.ndarray) -> np.ndarray:
    c = np.float32(math.sqrt(2.0 / math.pi))
    return (
        np.float32(0.5)
        * x
        * (np.float32(1.0) + np.tanh(c * (x + np.float32(0.044715) * x * x * x)))
    )


def _layer_norm(
    x: np.ndarray, weight: np.ndarray, bias: np.ndarray, eps: float = 1e-5
) -> np.ndarray:
    mean = x.mean(axis=-1, keepdims=True)
    var = ((x - mean) ** 2).mean(axis=-1, keepdims=True)
    return (x - mean) / np.sqrt(var + np.float32(eps)) * weight + bias


class _AevoraMiniModel:
    """NumPy forward pass for the exported MiniGPT weights."""

    def __init__(self, path: Path) -> None:
        if not path.is_file():
            raise EngineConnectionError(f"AEVORA Mini weights not found: {path}")
        try:
            with np.load(path, allow_pickle=False) as data:
                raw_meta = data["meta"]
                meta = json.loads(str(raw_meta.item()))
                self.arrays = {
                    name: np.asarray(data[name], dtype=np.float32)
                    for name in data.files
                    if name != "meta"
                }
        except (OSError, ValueError, KeyError) as exc:
            raise EngineConnectionError(
                f"Failed to load AEVORA Mini weights from {path}: {exc}"
            ) from exc

        self.meta = meta
        self.model_id = str(meta.get("model_id") or "aevora-mini")
        self.vocab: list[str] = list(meta["vocab"])
        self.stoi = {ch: i for i, ch in enumerate(self.vocab)}
        self.d_model = int(meta["d_model"])
        self.n_layer = int(meta["n_layer"])
        self.n_head = int(meta["n_head"])
        self.ctx = int(meta["ctx"])
        self.head_dim = self.d_model // self.n_head
        self.tok_emb = self.arrays["tok_emb_weight"]
        self.pos_emb = self.arrays["pos_emb_weight"]
        mask = np.full((self.ctx, self.ctx), -1e9, dtype=np.float32)
        self.causal_mask = np.triu(mask, k=1)
        self._blocks = [
            {
                "ln1_w": self.arrays[f"blocks_{i}_ln1_weight"],
                "ln1_b": self.arrays[f"blocks_{i}_ln1_bias"],
                "q": self.arrays[f"blocks_{i}_q_weight"],
                "k": self.arrays[f"blocks_{i}_k_weight"],
                "v": self.arrays[f"blocks_{i}_v_weight"],
                "proj": self.arrays[f"blocks_{i}_proj_weight"],
                "ln2_w": self.arrays[f"blocks_{i}_ln2_weight"],
                "ln2_b": self.arrays[f"blocks_{i}_ln2_bias"],
                "fc1": self.arrays[f"blocks_{i}_fc1_weight"],
                "fc2": self.arrays[f"blocks_{i}_fc2_weight"],
            }
            for i in range(self.n_layer)
        ]
        self.ln_f_w = self.arrays["ln_f_weight"]
        self.ln_f_b = self.arrays["ln_f_bias"]

    def encode(self, text: str) -> list[int]:
        return [self.stoi[ch] for ch in text if ch in self.stoi]

    def _block(self, x: np.ndarray, weights: dict[str, np.ndarray]) -> np.ndarray:
        seq_len = x.shape[0]
        h = _layer_norm(x, weights["ln1_w"], weights["ln1_b"])
        q = (h @ weights["q"].T).reshape(seq_len, self.n_head, self.head_dim)
        k = (h @ weights["k"].T).reshape(seq_len, self.n_head, self.head_dim)
        v = (h @ weights["v"].T).reshape(seq_len, self.n_head, self.head_dim)
        q = q.transpose(1, 0, 2)
        k = k.transpose(1, 0, 2)
        v = v.transpose(1, 0, 2)

        scores = (q @ k.transpose(0, 2, 1)) / np.float32(math.sqrt(self.head_dim))
        scores = scores + self.causal_mask[:seq_len, :seq_len]
        scores = scores - scores.max(axis=-1, keepdims=True)
        probs = np.exp(scores)
        probs = probs / probs.sum(axis=-1, keepdims=True)
        attn = (probs @ v).transpose(1, 0, 2).reshape(seq_len, self.d_model)
        x = x + attn @ weights["proj"].T

        h = _layer_norm(x, weights["ln2_w"], weights["ln2_b"])
        x = x + _gelu(h @ weights["fc1"].T) @ weights["fc2"].T
        return x

    def next_logits(self, token_ids: list[int]) -> np.ndarray:
        ids = np.asarray(token_ids[-self.ctx :], dtype=np.int64)
        seq_len = len(ids)
        x = self.tok_emb[ids] + self.pos_emb[:seq_len]
        for weights in self._blocks:
            x = self._block(x, weights)
        x = _layer_norm(x, self.ln_f_w, self.ln_f_b)
        return x[-1] @ self.tok_emb.T


@EngineRegistry.register("aevora-mini")
class AevoraMiniEngine(InferenceEngine):
    """Local NumPy inference for the from-scratch AEVORA Mini model."""

    engine_id = "aevora-mini"
    is_cloud = False

    def __init__(self, weights_path: str | Path | None = None) -> None:
        configured = (
            str(weights_path)
            if weights_path is not None
            else os.environ.get("AEVORA_MINI_WEIGHTS", "").strip()
        )
        self._weights_path = (
            Path(configured).expanduser() if configured else DEFAULT_WEIGHTS
        )
        self._model: _AevoraMiniModel | None = None
        self._load_error: str | None = None
        self._model_id = "aevora-mini"

    def _ensure_model(self) -> _AevoraMiniModel:
        if self._model is not None:
            return self._model
        try:
            model = _AevoraMiniModel(self._weights_path)
        except EngineConnectionError as exc:
            self._load_error = str(exc)
            raise
        except (KeyError, TypeError, ValueError) as exc:
            message = f"Invalid AEVORA Mini weights in {self._weights_path}: {exc}"
            self._load_error = message
            raise EngineConnectionError(message) from exc
        self._model = model
        self._model_id = model.model_id
        self._load_error = None
        return model

    def health(self) -> bool:
        try:
            self._ensure_model()
        except EngineConnectionError:
            return False
        return True

    def list_models(self) -> List[str]:
        return [self._model_id]

    def can_serve(self, model: str) -> bool:
        name = (model or "").strip().lower()
        return not name or name in _MODEL_ALIASES or name == self._model_id.lower()

    def _build_prompt(
        self, model: _AevoraMiniModel, messages: Sequence[Message]
    ) -> str:
        # AEVORA Mini is trained on aligned single-turn Q&A examples and raw
        # corpus text, so it answers the latest user turn rather than replaying
        # the whole conversation (which would exceed its tiny context).
        text = ""
        for message in reversed(messages):
            role = getattr(message.role, "value", message.role)
            if role == "user":
                text = (getattr(message, "text", "") or "").strip()
                break
        if not text:
            for message in reversed(messages):
                role = getattr(message.role, "value", message.role)
                if role != "system":
                    candidate = (getattr(message, "text", "") or "").strip()
                    if candidate:
                        text = candidate
                        break
        max_user_chars = max(1, model.ctx - 3)
        if len(text) > max_user_chars:
            text = text[-max_user_chars:]
        return f"{USER_MARK}{text}{ASSISTANT_MARK}"

    @staticmethod
    def _sample(
        logits: np.ndarray,
        *,
        temperature: float,
        top_k: int,
        rng: np.random.Generator,
    ) -> int:
        if temperature <= 0:
            return int(np.argmax(logits))
        scaled = logits.astype(np.float64) / max(float(temperature), 1e-5)
        if top_k > 0 and top_k < len(scaled):
            indices = np.argpartition(scaled, -top_k)[-top_k:]
            candidate = scaled[indices]
            candidate = candidate - candidate.max()
            probs = np.exp(candidate)
            probs = probs / probs.sum()
            return int(rng.choice(indices, p=probs))
        scaled = scaled - scaled.max()
        probs = np.exp(scaled)
        probs = probs / probs.sum()
        return int(rng.choice(len(scaled), p=probs))

    def _iterate(
        self,
        messages: Sequence[Message],
        *,
        temperature: float,
        max_tokens: int,
        top_k: int = 40,
        seed: int | None = None,
    ) -> Iterator[tuple[str, dict[str, Any]]]:
        model = self._ensure_model()
        prompt = self._build_prompt(model, messages)
        token_ids = model.encode(prompt) or [model.stoi.get(" ", 0)]
        prompt_tokens = len(token_ids)
        rng = np.random.default_rng(seed)
        max_new = max(0, min(int(max_tokens), _MAX_NEW_CHARS))
        generated = 0
        started = False
        finish_reason = "length"

        for _ in range(max_new):
            logits = model.next_logits(token_ids)
            next_id = self._sample(
                logits, temperature=temperature, top_k=top_k, rng=rng
            )
            token_ids.append(next_id)
            char = model.vocab[next_id]
            if char == END_MARK:
                finish_reason = "stop"
                break
            if char in (USER_MARK, ASSISTANT_MARK):
                finish_reason = "stop"
                break
            if not started and char.isspace():
                continue
            started = True
            generated += 1
            yield char, {"finish_reason": None, "usage": None}

        yield (
            "",
            {
                "finish_reason": finish_reason,
                "usage": {
                    "prompt_tokens": prompt_tokens,
                    "completion_tokens": generated,
                    "total_tokens": prompt_tokens + generated,
                },
            },
        )

    def generate(
        self,
        messages: Sequence[Message],
        *,
        model: str,
        temperature: float = 0.7,
        max_tokens: int = 1024,
        **kwargs: Any,
    ) -> Dict[str, Any]:
        del model
        top_k = int(kwargs.get("top_k", 40))
        seed = kwargs.get("seed")
        text_parts: list[str] = []
        usage: dict[str, Any] = {}
        finish_reason = "stop"
        for chunk, info in self._iterate(
            messages,
            temperature=temperature,
            max_tokens=max_tokens,
            top_k=top_k,
            seed=seed,
        ):
            if chunk:
                text_parts.append(chunk)
            if info.get("finish_reason"):
                finish_reason = info["finish_reason"]
            if info.get("usage"):
                usage = info["usage"]
        return {
            "content": "".join(text_parts),
            "usage": usage,
            "finish_reason": finish_reason,
            "model": self._model_id,
        }

    async def stream(
        self,
        messages: Sequence[Message],
        *,
        model: str,
        temperature: float = 0.7,
        max_tokens: int = 1024,
        **kwargs: Any,
    ) -> AsyncIterator[str]:
        del model
        top_k = int(kwargs.get("top_k", 40))
        seed = kwargs.get("seed")
        for chunk, info in self._iterate(
            messages,
            temperature=temperature,
            max_tokens=max_tokens,
            top_k=top_k,
            seed=seed,
        ):
            if chunk:
                await asyncio.sleep(0)
                yield chunk
                continue
            if info.get("finish_reason"):
                break


__all__ = ["AevoraMiniEngine"]
