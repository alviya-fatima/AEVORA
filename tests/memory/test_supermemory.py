"""Tests for the Supermemory v5 fact store."""

from __future__ import annotations

import json
import time
from types import SimpleNamespace

import httpx

from openjarvis.core.config import StorageConfig
from openjarvis.memory.service import MemoryService, build_memory_service
from openjarvis.memory.store import (
    TRUST_AUTO,
    TRUST_TRUSTED,
    TRUST_UNTRUSTED,
    create_fact_store,
)
from openjarvis.memory.supermemory import (
    DEFAULT_NAMESPACE,
    SupermemoryFactStore,
)


def _store(tmp_path, handler, **kwargs):
    requests = []

    def capture(request):
        requests.append(request)
        return handler(request)

    options = {
        "api_key": "sm-secret",
        "namespace": "user_42",
        "base_url": "https://api.supermemory.ai",
        "transport": httpx.MockTransport(capture),
    }
    options.update(kwargs)
    store = SupermemoryFactStore(tmp_path / "facts.jsonl", **options)
    return store, requests


def _body(request):
    return json.loads(request.content)


def _wait_until(predicate, timeout=2.0, interval=0.01):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if predicate():
            return True
        time.sleep(interval)
    return predicate()


def test_add_uploads_v5_document_and_keeps_local_mirror(tmp_path):
    store, requests = _store(
        tmp_path,
        lambda request: httpx.Response(200, json={"id": "fact-x", "status": "queued"}),
    )

    assert (
        store.add_with_trust("User prefers dark mode", source="chat", trust=TRUST_AUTO)
        is True
    )
    assert [fact.text for fact in store.list()] == ["User prefers dark mode"]
    assert store.count() == 1
    assert store.remote_enabled is True
    assert len(requests) == 1

    request = requests[0]
    assert request.method == "POST"
    assert request.url.path == "/ns/user_42/document"
    assert request.headers["authorization"] == "Bearer sm-secret"
    payload = _body(request)
    assert payload["content"] == "User prefers dark mode"
    assert payload["id"].startswith("fact-")
    assert len(payload["id"]) <= 255
    assert payload["taskType"] == "memory"
    assert payload["dreaming"] == "instant"
    assert payload["supportingContext"]
    assert payload["metadata"] == {
        "aevora_type": "fact",
        "source": "chat",
        "trust": TRUST_AUTO,
    }
    assert "containerTag" not in payload
    assert "/v3/" not in str(request.url)
    assert "/v4/" not in str(request.url)


def test_store_without_key_is_local_only(tmp_path):
    store, requests = _store(tmp_path, lambda request: httpx.Response(500), api_key="")

    assert store.remote_enabled is False
    assert store.add("User likes tea") is True
    assert requests == []
    assert store.search("tea") == []
    assert store.profile() == []
    assert store.ingest_exchange("I like tea", "Noted.") is False
    assert requests == []


def test_non_recallable_trust_is_not_uploaded(tmp_path):
    store, requests = _store(
        tmp_path,
        lambda request: httpx.Response(200, json={"id": "x", "status": "done"}),
    )

    assert store.add_with_trust("quarantined", trust=TRUST_UNTRUSTED) is True
    assert not store.list()[0].trusted_for_recall
    assert requests == []


def test_trusted_fact_upload_uses_trusted_metadata(tmp_path):
    store, requests = _store(
        tmp_path,
        lambda request: httpx.Response(200, json={"id": "x", "status": "done"}),
    )

    assert store.add_with_trust("Verified fact", source="review", trust=TRUST_TRUSTED)
    assert _body(requests[0])["metadata"]["trust"] == TRUST_TRUSTED


def test_http_error_is_sanitized_and_local_fact_survives(tmp_path):
    def handler(request):
        return httpx.Response(500, text="upstream failed with sm-secret")

    store, requests = _store(tmp_path, handler)

    assert store.add("User works on AEVORA") is True
    assert len(requests) == 1
    assert "HTTP 500" in store.last_error
    assert "sm-secret" not in store.last_error
    assert [fact.text for fact in store.list()] == ["User works on AEVORA"]


def test_network_error_is_sanitized(tmp_path):
    def handler(request):
        raise httpx.ConnectError("connect failed with sm-secret", request=request)

    store, requests = _store(tmp_path, handler)

    assert store.add("User lives in Berlin") is True
    assert len(requests) == 1
    assert "ConnectError" in store.last_error
    assert "sm-secret" not in store.last_error
    assert store.count() == 1


def test_search_uses_v5_shape_and_parses_memories_and_chunks(tmp_path):
    seen = {}

    def handler(request):
        seen["body"] = _body(request)
        return httpx.Response(
            200,
            json={
                "results": [
                    {
                        "id": "m1",
                        "memory": "User lives in Berlin",
                        "metadata": {"aevora_type": "conversation"},
                        "similarity": 0.91,
                    },
                    {
                        "id": "c1",
                        "chunk": "User: I moved to Paris.",
                        "metadata": {},
                        "similarity": 0.8,
                    },
                    {
                        "id": "m2",
                        "memory": "user lives in berlin",
                        "metadata": {},
                        "similarity": 0.7,
                    },
                    {"id": "empty", "memory": "   "},
                    "not-a-dict",
                ],
                "searchTime": 12,
            },
        )

    store, requests = _store(tmp_path, handler)

    facts = store.search("where do I live?", limit=5)

    assert len(requests) == 1
    assert requests[0].url.path == "/ns/user_42/search"
    assert seen["body"] == {
        "query": "where do I live?",
        "searchMode": "hybrid",
        "limit": 5,
        "threshold": 0.25,
        "rewriteQuery": False,
    }
    assert [fact.text for fact in facts] == [
        "User lives in Berlin",
        "User: I moved to Paris.",
    ]
    assert facts[0].source == "supermemory:conversation"
    assert facts[1].source == "supermemory:supermemory"
    assert all(fact.trust == TRUST_AUTO for fact in facts)


def test_search_limits_and_truncates_query(tmp_path):
    seen = {}

    def handler(request):
        seen["body"] = _body(request)
        return httpx.Response(200, json={"results": [], "searchTime": 1})

    store, _ = _store(tmp_path, handler)

    assert store.search("q" * 3000, limit=500) == []
    assert len(seen["body"]["query"]) == 2000
    assert seen["body"]["limit"] == 100


def test_profile_parses_static_dynamic_and_buckets(tmp_path):
    seen = {}

    def handler(request):
        seen["method"] = request.method
        seen["body"] = _body(request)
        return httpx.Response(
            200,
            json={
                "profile": {
                    "static": [
                        {"id": "1", "memory": "User name is Alex"},
                        "User prefers concise answers",
                    ],
                    "dynamic": [{"id": "2", "memory": "Building AEVORA"}],
                    "buckets": {
                        "goals": [
                            {"id": "3", "memory": "Launch in Q1"},
                            {"id": "4", "memory": "User name is Alex"},
                        ],
                        "empty": [],
                    },
                }
            },
        )

    store, requests = _store(tmp_path, handler)

    facts = store.profile()

    assert requests[0].url.path == "/ns/user_42/profile"
    assert seen == {"method": "POST", "body": {}}
    assert [fact.text for fact in facts] == [
        "User name is Alex",
        "User prefers concise answers",
        "Building AEVORA",
        "Launch in Q1",
    ]
    assert facts[0].source == "supermemory:profile"
    assert facts[2].source == "supermemory:profile"
    assert facts[3].source == "supermemory:bucket:goals"


def test_ingest_exchange_posts_conversation_document(tmp_path):
    store, requests = _store(
        tmp_path,
        lambda request: httpx.Response(200, json={"id": "doc", "status": "queued"}),
    )

    assert store.ingest_exchange("I prefer jasmine tea", "Noted.") is True
    assert store.ingest_exchange("   ", "ignored") is False
    assert len(requests) == 1

    payload = _body(requests[0])
    assert requests[0].url.path == "/ns/user_42/document"
    assert payload["content"] == "User: I prefer jasmine tea\nAssistant: Noted."
    assert payload["id"].startswith("chat-")
    assert payload["metadata"] == {"aevora_type": "conversation"}
    assert payload["taskType"] == "memory"
    assert payload["dreaming"] == "instant"


def test_recall_combines_local_profile_search_and_dedupes(tmp_path):
    def handler(request):
        path = request.url.path
        if path.endswith("/profile"):
            return httpx.Response(
                200,
                json={
                    "profile": {
                        "static": [{"id": "p1", "memory": "User lives in Lisbon"}],
                        "dynamic": [
                            {"id": "p2", "memory": "User likes concise answers"}
                        ],
                        "buckets": {},
                    }
                },
            )
        if path.endswith("/search"):
            return httpx.Response(
                200,
                json={
                    "results": [
                        {
                            "id": "m1",
                            "memory": "User likes concise answers",
                            "metadata": {},
                        },
                        {
                            "id": "m2",
                            "memory": "User works on AEVORA",
                            "metadata": {},
                        },
                    ],
                    "searchTime": 5,
                },
            )
        return httpx.Response(200, json={"id": "doc", "status": "queued"})

    store, requests = _store(tmp_path, handler)
    assert store.add("User likes concise answers") is True
    requests.clear()

    facts = store.recall("what does the user like?", limit=3)

    assert [fact.text for fact in facts] == [
        "User likes concise answers",
        "User lives in Lisbon",
        "User works on AEVORA",
    ]
    paths = sorted(request.url.path for request in requests)
    assert paths == [
        "/ns/user_42/profile",
        "/ns/user_42/search",
    ]


def test_factory_constructs_supermemory_store(tmp_path):
    store = create_fact_store(
        "supermemory",
        path=tmp_path / "facts.jsonl",
        max_facts=7,
        namespace="team:alex",
        base_url="https://example.test/",
        api_key="sm-key",
    )

    assert isinstance(store, SupermemoryFactStore)
    assert store.namespace == "team:alex"
    assert store.remote_enabled is True
    assert store._base_url == "https://example.test"


def test_invalid_namespace_falls_back_to_default(tmp_path):
    store = SupermemoryFactStore(
        tmp_path / "facts.jsonl", api_key="", namespace="bad/namespace"
    )
    assert store.namespace == DEFAULT_NAMESPACE


def test_build_memory_service_uses_supermemory_without_engine(tmp_path, monkeypatch):
    monkeypatch.setenv("SUPERMEMORY_API_KEY", "sm-key")
    cfg = SimpleNamespace(
        memory=StorageConfig(
            enabled=True,
            backend="supermemory",
            facts_path=str(tmp_path / "facts.jsonl"),
            supermemory_namespace="alex",
        )
    )

    svc = build_memory_service(cfg, None, "")

    assert isinstance(svc, MemoryService)
    assert isinstance(svc._store, SupermemoryFactStore)
    assert svc._extractor is None
    assert svc._store.namespace == "alex"


def test_build_memory_service_supermemory_without_key_needs_engine(
    tmp_path, monkeypatch
):
    monkeypatch.delenv("SUPERMEMORY_API_KEY", raising=False)
    monkeypatch.delenv("SUPERMEMORY_KEY", raising=False)
    cfg = SimpleNamespace(
        memory=StorageConfig(
            enabled=True,
            backend="supermemory",
            facts_path=str(tmp_path / "facts.jsonl"),
        )
    )

    assert build_memory_service(cfg, None, "") is None


def test_memory_service_ingests_exchange_without_extractor_and_recalls(tmp_path):
    requests = []

    def handler(request):
        requests.append(request)
        path = request.url.path
        if path.endswith("/profile"):
            return httpx.Response(
                200,
                json={
                    "profile": {
                        "static": [{"id": "p1", "memory": "User drinks green tea"}],
                        "dynamic": [],
                        "buckets": {},
                    }
                },
            )
        if path.endswith("/search"):
            return httpx.Response(
                200,
                json={
                    "results": [
                        {
                            "id": "m1",
                            "memory": "User prefers jasmine tea",
                            "metadata": {},
                        }
                    ],
                    "searchTime": 2,
                },
            )
        return httpx.Response(200, json={"id": "doc", "status": "queued"})

    store = SupermemoryFactStore(
        tmp_path / "facts.jsonl",
        api_key="sm-secret",
        namespace="user_42",
        transport=httpx.MockTransport(handler),
    )
    svc = MemoryService(store, None)
    svc.start()
    try:
        assert svc.submit("I prefer jasmine tea", "Noted.") is True
        assert _wait_until(
            lambda: any(r.url.path.endswith("/document") for r in requests)
        )
        facts = svc.recall("what tea do I like?")
    finally:
        svc.stop()

    document = next(r for r in requests if r.url.path.endswith("/document"))
    assert _body(document)["content"] == "User: I prefer jasmine tea\nAssistant: Noted."
    assert [fact.text for fact in facts] == [
        "User drinks green tea",
        "User prefers jasmine tea",
    ]
