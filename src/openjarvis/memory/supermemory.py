"""Supermemory (API v5) backed long-term memory store.

Uses Supermemory's namespace-scoped v5 API:

* ``POST /ns/{namespace}/document`` ingests facts and full chat exchanges.
* ``POST /ns/{namespace}/search`` retrieves relevant memories/chunks.
* ``POST /ns/{namespace}/profile`` returns Supermemory's maintained user
  profile (static + dynamic facts).

A local JSONL mirror (the same format as :class:`LocalFactStore`) keeps
``list``/``count`` fast and provides offline fallback. Remote calls are
best-effort: failures are logged with sanitized messages and never block a
chat reply or leak the API key.
"""

from __future__ import annotations

import hashlib
import logging
import os
import re
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, List

import httpx

from openjarvis.core.registry import FactStoreRegistry
from openjarvis.memory.store import (
    RECALLABLE_TRUST_TIERS,
    TRUST_AUTO,
    Fact,
    FactStore,
    LocalFactStore,
)

logger = logging.getLogger(__name__)

DEFAULT_BASE_URL = "https://api.supermemory.ai"
DEFAULT_NAMESPACE = "aevora"
_NAMESPACE_RE = re.compile(r"^[a-zA-Z0-9_:-]{1,100}$")
_SUPPORTING_CONTEXT = (
    "Personal assistant memory for AEVORA. Focus on durable facts about the "
    "user: identity, preferences, goals, ongoing projects, relationships, and "
    "constraints."
)
_MAX_EXCHANGE_CHARS = 8000


def _valid_namespace(value: str | None) -> str:
    candidate = (value or "").strip()
    return candidate if _NAMESPACE_RE.match(candidate) else DEFAULT_NAMESPACE


@FactStoreRegistry.register("supermemory")
class SupermemoryFactStore(FactStore):
    """Fact store backed by Supermemory v5 with a local JSONL mirror."""

    def __init__(
        self,
        path: str | Path | None = None,
        *,
        max_facts: int = 1000,
        api_key: str | None = None,
        namespace: str | None = None,
        base_url: str | None = None,
        timeout: float = 6.0,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self._local = LocalFactStore(path, max_facts=max_facts)
        self._api_key = (
            api_key
            if api_key is not None
            else (
                os.environ.get("SUPERMEMORY_API_KEY", "")
                or os.environ.get("SUPERMEMORY_KEY", "")
            )
        ).strip()
        self._namespace = _valid_namespace(
            namespace or os.environ.get("SUPERMEMORY_NAMESPACE") or DEFAULT_NAMESPACE
        )
        self._base_url = (
            (base_url or os.environ.get("SUPERMEMORY_BASE_URL") or DEFAULT_BASE_URL)
            .strip()
            .rstrip("/")
        )
        self._timeout = float(timeout)
        self._transport = transport
        self._last_error = ""

    # -- diagnostics --------------------------------------------------------

    @property
    def namespace(self) -> str:
        return self._namespace

    @property
    def last_error(self) -> str:
        return self._last_error

    @property
    def remote_enabled(self) -> bool:
        return bool(self._api_key)

    def _endpoint(self, suffix: str) -> str:
        return f"{self._base_url}/ns/{self._namespace}/{suffix.lstrip('/')}"

    def _post(self, suffix: str, payload: dict[str, Any]) -> dict[str, Any] | None:
        if not self._api_key:
            self._last_error = "SUPERMEMORY_API_KEY is not configured"
            return None
        try:
            with httpx.Client(
                timeout=self._timeout, transport=self._transport
            ) as client:
                response = client.post(
                    self._endpoint(suffix),
                    headers={
                        "Authorization": f"Bearer {self._api_key}",
                        "Content-Type": "application/json",
                    },
                    json=payload,
                )
        except Exception as exc:  # noqa: BLE001 - network must not crash callers
            self._last_error = f"Supermemory request failed ({type(exc).__name__})"
            logger.warning("Supermemory request failed: %s", type(exc).__name__)
            return None
        if response.status_code >= 400:
            self._last_error = (
                f"Supermemory request failed (HTTP {response.status_code})"
            )
            logger.warning("Supermemory request failed (HTTP %s)", response.status_code)
            return None
        try:
            data = response.json()
        except ValueError:
            self._last_error = "Supermemory returned invalid JSON"
            return None
        return data if isinstance(data, dict) else None

    # -- FactStore API ------------------------------------------------------

    def add(self, text: str, source: str = "") -> bool:
        return self.add_with_trust(text, source=source, trust=TRUST_AUTO)

    def add_with_trust(self, text: str, source: str = "", trust: str = "") -> bool:
        normalized_trust = (trust or "").strip().lower()
        stored_locally = self._local.add_with_trust(text, source=source, trust=trust)
        if not stored_locally:
            return False
        if normalized_trust not in RECALLABLE_TRUST_TIERS:
            return True
        cleaned = (text or "").strip()
        if not cleaned or not self._api_key:
            return True
        digest = hashlib.sha256(cleaned.lower().encode("utf-8")).hexdigest()[:32]
        payload = {
            "content": cleaned,
            "id": f"fact-{digest}",
            "metadata": {
                "aevora_type": "fact",
                "source": source or "auto",
                "trust": normalized_trust or TRUST_AUTO,
            },
            "taskType": "memory",
            "dreaming": "instant",
            "supportingContext": _SUPPORTING_CONTEXT,
        }
        if self._post("document", payload) is None:
            logger.debug("Supermemory fact upload skipped/failed; kept local mirror")
        return True

    def set_trust(self, index: int, trust: str) -> bool:
        return self._local.set_trust(index, trust)

    def promote_reviewed(self, index: int, expected_text: str) -> bool:
        return self._local.promote_reviewed(index, expected_text)

    def list(self) -> List[Fact]:
        return self._local.list()

    def clear(self) -> int:
        return self._local.clear()

    def count(self) -> int:
        return self._local.count()

    @property
    def path(self) -> Path:
        return self._local.path

    # -- Supermemory operations --------------------------------------------

    def ingest_exchange(self, user_text: str, assistant_text: str = "") -> bool:
        """Send a completed conversation turn to Supermemory for extraction."""
        if not self._api_key:
            return False
        user_text = (user_text or "").strip()
        if not user_text:
            return False
        assistant_text = (assistant_text or "").strip()
        content = f"User: {user_text[:_MAX_EXCHANGE_CHARS]}"
        if assistant_text:
            content += f"\nAssistant: {assistant_text[:_MAX_EXCHANGE_CHARS]}"
        payload = {
            "content": content,
            "id": f"chat-{uuid.uuid4().hex}",
            "metadata": {"aevora_type": "conversation"},
            "taskType": "memory",
            "dreaming": "instant",
            "supportingContext": _SUPPORTING_CONTEXT,
        }
        return self._post("document", payload) is not None

    def _facts_from_results(self, data: dict[str, Any] | None) -> List[Fact]:
        if not data:
            return []
        raw = data.get("results")
        if not isinstance(raw, list):
            return []
        facts: List[Fact] = []
        seen: set[str] = set()
        for item in raw:
            if not isinstance(item, dict):
                continue
            text = item.get("memory") or item.get("chunk") or ""
            text = str(text).strip()
            key = text.lower()
            if not text or key in seen:
                continue
            seen.add(key)
            metadata = item.get("metadata")
            if not isinstance(metadata, dict):
                metadata = {}
            source = str(metadata.get("aevora_type") or "supermemory")
            facts.append(
                Fact(
                    text=text[:4000],
                    source=f"supermemory:{source}",
                    created_at=time.time(),
                    trust=TRUST_AUTO,
                )
            )
        return facts

    def search(self, query: str, limit: int = 5) -> List[Fact]:
        """Semantic search over Supermemory memories and chunks."""
        query = (query or "").strip()
        if not query or not self._api_key:
            return []
        payload = {
            "query": query[:2000],
            "searchMode": "hybrid",
            "limit": max(1, min(int(limit), 100)),
            "threshold": 0.25,
            "rewriteQuery": False,
        }
        return self._facts_from_results(self._post("search", payload))

    def profile(self) -> List[Fact]:
        """Fetch Supermemory's maintained static/dynamic user profile."""
        if not self._api_key:
            return []
        data = self._post("profile", {})
        if not data:
            return []
        profile = data.get("profile")
        if not isinstance(profile, dict):
            return []
        facts: List[Fact] = []
        seen: set[str] = set()

        def _collect(items: Any, source: str) -> None:
            if not isinstance(items, list):
                return
            for item in items:
                if isinstance(item, dict):
                    text = str(item.get("memory") or "").strip()
                else:
                    text = str(item or "").strip()
                key = text.lower()
                if not text or key in seen:
                    continue
                seen.add(key)
                facts.append(
                    Fact(
                        text=text[:4000],
                        source=source,
                        created_at=time.time(),
                        trust=TRUST_AUTO,
                    )
                )

        _collect(profile.get("static"), "supermemory:profile")
        _collect(profile.get("dynamic"), "supermemory:profile")
        buckets = profile.get("buckets")
        if isinstance(buckets, dict):
            for name, items in buckets.items():
                _collect(items, f"supermemory:bucket:{name}")
        return facts

    def recall(self, query: str, limit: int = 5) -> List[Fact]:
        """Combine local mirror, profile and semantic search, deduped."""
        combined: List[Fact] = []
        seen: set[str] = set()

        def _add(facts: List[Fact]) -> None:
            for fact in facts:
                key = fact.text.strip().lower()
                if key and fact.trusted_for_recall and key not in seen:
                    seen.add(key)
                    combined.append(fact)

        _add(self._local.list())
        if self._api_key:
            with ThreadPoolExecutor(max_workers=2) as pool:
                profile_future = pool.submit(self.profile)
                search_future = pool.submit(self.search, query, limit=limit)
                try:
                    profile_facts = profile_future.result()
                except Exception:  # noqa: BLE001 - recall is best-effort
                    logger.debug("Supermemory profile recall failed", exc_info=True)
                    profile_facts = []
                try:
                    search_facts = search_future.result()
                except Exception:  # noqa: BLE001 - recall is best-effort
                    logger.debug("Supermemory search recall failed", exc_info=True)
                    search_facts = []
            _add(profile_facts)
            _add(search_facts)
        return combined


__all__ = [
    "DEFAULT_BASE_URL",
    "DEFAULT_NAMESPACE",
    "SupermemoryFactStore",
]
