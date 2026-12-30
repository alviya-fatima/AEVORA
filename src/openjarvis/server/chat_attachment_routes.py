"""Chat attachment extraction for the AEVORA chat UI.

``POST /v1/chat/attachments`` accepts files of any type and returns their
metadata plus whatever content can be read out of them: decoded text,
PDF/Office text, ZIP listings, or a base64 image payload for vision-capable
models. Binary files that cannot be read still come back with their name,
type and size so the model knows they were attached.

Extraction is best-effort: an unreadable or unsupported file never fails the
whole request, it just carries a note explaining what happened.
"""

from __future__ import annotations

import base64
import html
import io
import mimetypes
import re
import uuid
import zipfile
from pathlib import Path
from typing import List, Optional, Tuple

from fastapi import APIRouter, File, HTTPException, UploadFile
from pydantic import BaseModel

router = APIRouter(prefix="/v1/chat", tags=["chat-attachments"])

MAX_FILES = 8
MAX_FILE_BYTES = 25 * 1024 * 1024
MAX_TEXT_CHARS = 12000
MAX_IMAGE_BYTES = 4 * 1024 * 1024
MAX_ZIP_ENTRIES = 200

_IMAGE_EXTENSIONS = {
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".webp",
    ".bmp",
    ".tif",
    ".tiff",
    ".avif",
}
_OFFICE_EXTENSIONS = {".docx", ".xlsx", ".pptx", ".odt", ".ods", ".odp", ".epub"}
_T_TEXT_RE = re.compile(
    r"<(?:\w+:)?t(?:\s[^>]*)?>(.*?)</(?:\w+:)?t>",
    re.DOTALL,
)


class ChatAttachmentInfo(BaseModel):
    id: str
    filename: str
    media_type: str
    size: int
    kind: str  # "text" | "image" | "binary"
    text: str = ""
    truncated: bool = False
    note: str = ""
    image_base64: Optional[str] = None


class ChatAttachmentResponse(BaseModel):
    files: List[ChatAttachmentInfo]


def _safe_filename(filename: Optional[str]) -> str:
    name = Path(filename or "file").name
    name = "".join(ch for ch in name if ch.isprintable()).strip()
    return name[:200] or "file"


def _extension(filename: str) -> str:
    return Path(filename).suffix.lower()


def _decode_text(data: bytes) -> Optional[str]:
    """Return decoded text, or ``None`` when *data* looks like binary."""
    if not data:
        return ""
    if data.startswith((b"\xff\xfe\x00\x00", b"\x00\x00\xfe\xff")):
        try:
            return data.decode("utf-32")
        except UnicodeDecodeError:
            pass
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        try:
            return data.decode("utf-16")
        except UnicodeDecodeError:
            pass
    if b"\x00" not in data[:8192]:
        try:
            return data.decode("utf-8-sig")
        except UnicodeDecodeError:
            pass
    # No BOM and invalid UTF-8 (or embedded NULs): treat mostly-control bytes
    # as binary, otherwise fall back to latin-1 so legacy text files still work.
    sample = data[:8192]
    control = sum(1 for byte in sample if byte < 9 or 13 < byte < 32 or byte == 127)
    if sample and control / len(sample) > 0.05:
        return None
    try:
        return data.decode("latin-1")
    except UnicodeDecodeError:  # pragma: no cover - latin-1 never fails
        return None


def _extract_pdf(data: bytes) -> Tuple[str, str]:
    """Return ``(text, note)`` for a PDF payload."""
    try:
        import pdfplumber  # type: ignore[import-untyped]

        with pdfplumber.open(io.BytesIO(data)) as pdf:
            pages = [page.extract_text() or "" for page in pdf.pages]
        return "\n\n".join(pages), ""
    except ImportError:
        pass
    except Exception as exc:
        return "", f"PDF could not be parsed: {exc}"

    try:
        from PyPDF2 import PdfReader  # type: ignore[import-untyped]

        reader = PdfReader(io.BytesIO(data))
        return "\n\n".join((page.extract_text() or "") for page in reader.pages), ""
    except ImportError:
        return "", (
            "PDF parsing requires pdfplumber or PyPDF2; only metadata was sent."
        )
    except Exception as exc:
        return "", f"PDF could not be parsed: {exc}"


def _xml_text(xml_bytes: bytes) -> str:
    xml = xml_bytes.decode("utf-8", errors="replace")
    matches = _T_TEXT_RE.findall(xml)
    if matches:
        return " ".join(html.unescape(m).strip() for m in matches if m.strip())
    plain = re.sub(r"<[^>]+>", " ", xml)
    plain = html.unescape(plain)
    return re.sub(r"\s+", " ", plain).strip()


def _zip_office_text(data: bytes, ext: str) -> Tuple[str, str]:
    """Extract text from OOXML/ODF/EPUB containers, or list ZIP entries."""
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        return "", ""

    with archive:
        names = archive.namelist()
        if ext == ".zip":
            lines: List[str] = []
            for name in names[:MAX_ZIP_ENTRIES]:
                try:
                    size = archive.getinfo(name).file_size
                except KeyError:
                    size = 0
                lines.append(f"{name} ({size} bytes)")
            if len(names) > MAX_ZIP_ENTRIES:
                lines.append(f"... {len(names) - MAX_ZIP_ENTRIES} more entries")
            return "\n".join(lines), "ZIP archive - listing of entries."

        targets: List[str]
        if ext == ".docx":
            targets = [
                name
                for name in names
                if name.startswith("word/")
                and name.endswith(".xml")
                and any(key in name for key in ("document", "header", "footer"))
            ]
        elif ext == ".xlsx":
            targets = (
                ["xl/sharedStrings.xml"]
                if "xl/sharedStrings.xml" in names
                else []
            )
            targets += sorted(
                name
                for name in names
                if re.match(r"xl/worksheets/sheet\d+\.xml$", name)
            )
        elif ext == ".pptx":
            targets = sorted(
                (
                    name
                    for name in names
                    if re.match(r"ppt/slides/slide\d+\.xml$", name)
                ),
                key=lambda name: int(re.search(r"(\d+)\.xml$", name).group(1)),
            )
        else:
            targets = [
                name
                for name in names
                if name.endswith((".xml", ".xhtml", ".html", ".htm"))
            ]

        chunks: List[str] = []
        for name in targets:
            try:
                text = _xml_text(archive.read(name))
            except Exception:
                continue
            if text:
                chunks.append(text)
        return "\n\n".join(chunks), ""


def _docx_text(data: bytes) -> Tuple[str, str]:
    try:
        from docx import Document  # type: ignore[import-untyped]

        document = Document(io.BytesIO(data))
        parts = [p.text for p in document.paragraphs if p.text.strip()]
        for table in document.tables:
            for row in table.rows:
                cells = [cell.text.strip() for cell in row.cells]
                if any(cells):
                    parts.append("\t".join(cells))
        return "\n\n".join(parts), ""
    except ImportError:
        pass
    except Exception:
        pass

    # python-docx missing or rejected the file: read the raw OOXML directly.
    text, _ = _zip_office_text(data, ".docx")
    if text:
        return text, ""
    return "", "DOCX parsing requires python-docx; only metadata was sent."


def _analyze_file(
    filename: str,
    content_type: str,
    data: bytes,
) -> ChatAttachmentInfo:
    ext = _extension(filename)
    media_type = (
        content_type
        or mimetypes.guess_type(filename)[0]
        or "application/octet-stream"
    )
    kind = "text"
    text = ""
    note = ""
    truncated = False
    image_base64: Optional[str] = None

    is_svg = ext == ".svg" or media_type == "image/svg+xml"
    is_image = not is_svg and (
        ext in _IMAGE_EXTENSIONS or media_type.startswith("image/")
    )

    if ext == ".pdf" or media_type == "application/pdf":
        text, note = _extract_pdf(data)
        if not text and not note:
            note = "No extractable text found in this PDF."
    elif ext in _OFFICE_EXTENSIONS:
        if ext == ".docx":
            text, note = _docx_text(data)
        else:
            text, _ = _zip_office_text(data, ext)
        if not text and not note:
            note = (
                f"No extractable text found in this {ext.lstrip('.').upper()} file."
            )
    elif ext == ".zip":
        text, note = _zip_office_text(data, ".zip")
        if not text:
            note = "ZIP archive is empty or could not be read."
    elif is_image:
        kind = "image"
        if not data:
            note = "Image file is empty."
        elif len(data) <= MAX_IMAGE_BYTES:
            image_base64 = base64.b64encode(data).decode("ascii")
            note = "Image attached for vision-capable models."
        else:
            note = (
                f"Image is larger than {MAX_IMAGE_BYTES // (1024 * 1024)} MB and "
                "was not attached inline; only metadata was sent."
            )
    else:
        decoded = _decode_text(data)
        if decoded is not None:
            text = decoded
        else:
            kind = "binary"
            note = (
                "Binary file - its contents cannot be read as text. Only the "
                "file name, type and size were shared with the model."
            )

    if len(data) == 0 and kind == "text" and not note:
        note = "File is empty."
    if len(text) > MAX_TEXT_CHARS:
        text = text[:MAX_TEXT_CHARS]
        truncated = True
        suffix = f"Content truncated to {MAX_TEXT_CHARS} characters."
        note = f"{note} {suffix}".strip()
    elif not text and kind == "text" and not note:
        note = "No extractable text found in this file."

    return ChatAttachmentInfo(
        id=uuid.uuid4().hex,
        filename=filename,
        media_type=media_type,
        size=len(data),
        kind=kind,
        text=text,
        truncated=truncated,
        note=note,
        image_base64=image_base64,
    )


@router.post("/attachments", response_model=ChatAttachmentResponse)
async def upload_chat_attachments(
    files: List[UploadFile] = File(...),
) -> ChatAttachmentResponse:
    """Extract text/metadata from files attached to a chat message."""
    if not files:
        raise HTTPException(status_code=400, detail="No files were provided")
    if len(files) > MAX_FILES:
        raise HTTPException(
            status_code=400,
            detail=f"Too many files (maximum {MAX_FILES} per message)",
        )

    results: List[ChatAttachmentInfo] = []
    for upload in files:
        filename = _safe_filename(upload.filename)
        data = await upload.read(MAX_FILE_BYTES + 1)
        if len(data) > MAX_FILE_BYTES:
            raise HTTPException(
                status_code=413,
                detail=(
                    f"{filename} exceeds the "
                    f"{MAX_FILE_BYTES // (1024 * 1024)} MB attachment limit"
                ),
            )
        results.append(
            _analyze_file(filename, upload.content_type or "", data)
        )
    return ChatAttachmentResponse(files=results)


__all__ = ["router"]
