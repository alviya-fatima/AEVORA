"""Tests for chat attachment extraction and image forwarding."""

from __future__ import annotations

import base64
import io
import zipfile
from unittest.mock import MagicMock

import pytest

fastapi = pytest.importorskip("fastapi")
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from openjarvis.server import chat_attachment_routes as attachment_routes  # noqa: E402
from openjarvis.server.chat_attachment_routes import router as attachment_router  # noqa: E402


@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(attachment_router)
    return TestClient(app)


def _upload(client, filename, data, content_type="application/octet-stream"):
    return client.post(
        "/v1/chat/attachments",
        files=[("files", (filename, data, content_type))],
    )


def _zip_bytes(entries: dict[str, bytes]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, data in entries.items():
            archive.writestr(name, data)
    return buffer.getvalue()


def test_extracts_text_from_multiple_file_types(client):
    response = client.post(
        "/v1/chat/attachments",
        files=[
            ("files", ("notes.txt", "hello from a text file".encode(), "text/plain")),
            ("files", ("script.py", b"print('hi')\n", "text/x-python")),
            ("files", ("data.json", b'{"ok": true}', "application/json")),
            ("files", ("README", b"no extension text", "text/plain")),
        ],
    )

    assert response.status_code == 200
    files = response.json()["files"]
    assert [item["filename"] for item in files] == [
        "notes.txt",
        "script.py",
        "data.json",
        "README",
    ]
    assert all(item["kind"] == "text" for item in files)
    assert files[0]["text"] == "hello from a text file"
    assert files[1]["text"] == "print('hi')\n"
    assert files[2]["text"] == '{"ok": true}'
    assert files[3]["text"] == "no extension text"
    assert files[0]["id"]
    assert files[0]["size"] == len(b"hello from a text file")


def test_latin1_text_is_decoded_instead_of_treated_as_binary(client):
    response = _upload(client, "legacy.txt", b"caf\xe9", "text/plain")

    assert response.status_code == 200
    item = response.json()["files"][0]
    assert item["kind"] == "text"
    assert item["text"] == "caf\xe9"


def test_image_returns_base64_payload_for_vision(client):
    payload = b"\x89PNG\r\n\x1a\n" + b"fake image bytes"
    response = _upload(client, "photo.png", payload, "image/png")

    assert response.status_code == 200
    item = response.json()["files"][0]
    assert item["kind"] == "image"
    assert item["text"] == ""
    assert base64.b64decode(item["image_base64"]) == payload
    assert "vision" in item["note"].lower()


def test_binary_file_keeps_metadata_and_explains_limit(client):
    payload = b"\x00\x01\x02\x03\x04\x05" * 64
    response = _upload(client, "archive.bin", payload, "application/octet-stream")

    assert response.status_code == 200
    item = response.json()["files"][0]
    assert item["kind"] == "binary"
    assert item["text"] == ""
    assert item["size"] == len(payload)
    assert item["filename"] == "archive.bin"
    assert "binary" in item["note"].lower()


def test_zip_archive_lists_entries(client):
    archive = _zip_bytes({"notes.txt": b"hello", "src/app.py": b"print(1)"})
    response = _upload(client, "bundle.zip", archive, "application/zip")

    assert response.status_code == 200
    item = response.json()["files"][0]
    assert item["kind"] == "text"
    assert "notes.txt" in item["text"]
    assert "src/app.py" in item["text"]
    assert "ZIP" in item["note"]


def test_docx_zip_fallback_extracts_text(client):
    document_xml = (
        b"<w:document xmlns:w='http://schemas.openxmlformats.org/wordprocessingml/2006/main'>"
        b"<w:body><w:p><w:r><w:t>Quarterly report</w:t></w:r></w:p>"
        b"<w:p><w:r><w:t>Revenue &amp; growth</w:t></w:r></w:p></w:body></w:document>"
    )
    docx = _zip_bytes({"word/document.xml": document_xml})
    response = _upload(
        client,
        "report.docx",
        docx,
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    )

    assert response.status_code == 200
    item = response.json()["files"][0]
    assert item["kind"] == "text"
    assert "Quarterly report" in item["text"]
    assert "Revenue & growth" in item["text"]


def test_long_text_is_truncated_with_note(client, monkeypatch):
    monkeypatch.setattr(attachment_routes, "MAX_TEXT_CHARS", 10)
    response = _upload(client, "long.txt", b"a" * 100, "text/plain")

    assert response.status_code == 200
    item = response.json()["files"][0]
    assert item["truncated"] is True
    assert item["text"] == "a" * 10
    assert "truncated" in item["note"].lower()


def test_filename_is_sanitized(client):
    response = _upload(client, "../../evil.txt", b"data", "text/plain")

    assert response.status_code == 200
    assert response.json()["files"][0]["filename"] == "evil.txt"


def test_rejects_too_many_files(client):
    files = [("files", (f"f{i}.txt", b"x", "text/plain")) for i in range(9)]
    response = client.post("/v1/chat/attachments", files=files)

    assert response.status_code == 400
    assert "Too many files" in response.json()["detail"]


def test_rejects_oversized_file(client, monkeypatch):
    monkeypatch.setattr(attachment_routes, "MAX_FILE_BYTES", 4)
    response = _upload(client, "big.txt", b"1234567890", "text/plain")

    assert response.status_code == 413
    assert "exceeds" in response.json()["detail"]


def _test_config():
    from openjarvis.core.config import JarvisConfig

    cfg = JarvisConfig()
    cfg.analytics.enabled = False
    cfg.traces.enabled = False
    cfg.security.enabled = False
    return cfg


def _make_engine():
    engine = MagicMock()
    engine.engine_id = "mock"
    engine.health.return_value = True
    engine.list_models.return_value = ["test-model"]
    engine.generate.return_value = {
        "content": "I can see the image",
        "usage": {"prompt_tokens": 5, "completion_tokens": 3, "total_tokens": 8},
        "model": "test-model",
        "finish_reason": "stop",
    }
    return engine


def test_chat_completions_forwards_images_to_engine_even_with_agent():
    from openjarvis.agents._stubs import AgentResult
    from openjarvis.server.app import create_app

    engine = _make_engine()
    agent = MagicMock()
    agent.agent_id = "mock"
    agent.run.return_value = AgentResult(content="from agent", turns=1)
    app = create_app(engine, "test-model", agent=agent, config=_test_config())
    client = TestClient(app)

    response = client.post(
        "/v1/chat/completions",
        json={
            "model": "test-model",
            "messages": [
                {
                    "role": "user",
                    "content": "What is in this picture?",
                    "images": ["aGVsbG8="],
                }
            ],
        },
    )

    assert response.status_code == 200
    agent.run.assert_not_called()
    engine.generate.assert_called_once()
    sent_messages = engine.generate.call_args.args[0]
    user_messages = [
        m for m in sent_messages if getattr(m.role, "value", m.role) == "user"
    ]
    assert user_messages
    assert user_messages[-1].images == ["aGVsbG8="]
