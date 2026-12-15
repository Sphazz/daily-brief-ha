"""Pure-Python ID3v2.3 / ID3v2.4 CHAP frame parser for chaptered MP3 files.

Lightweight, zero external dependencies, fast on low-spec Home Assistant hardware.
"""

from __future__ import annotations

import struct
from pathlib import Path
from typing import Any


def _decode_synchsafe(raw: bytes) -> int:
    return (
        ((raw[0] & 0x7F) << 21)
        | ((raw[1] & 0x7F) << 14)
        | ((raw[2] & 0x7F) << 7)
        | (raw[3] & 0x7F)
    )


def _decode_id3_text(encoding: int, payload: bytes) -> str:
    if encoding == 0:
        return payload.decode("latin-1", errors="replace").rstrip("\x00")
    if encoding == 1:
        # UTF-16 with BOM
        return payload.decode("utf-16", errors="replace").rstrip("\x00")
    if encoding == 2:
        # UTF-16BE without BOM
        return payload.decode("utf-16-be", errors="replace").rstrip("\x00")
    if encoding == 3:
        return payload.decode("utf-8", errors="replace").rstrip("\x00")
    return payload.decode("utf-8", errors="replace").rstrip("\x00")


def _extract_tit2_from_subframes(subdata: bytes, version_major: int) -> str:
    pos = 0
    length = len(subdata)
    while pos + 10 <= length:
        fid = subdata[pos : pos + 4]
        if fid == b"\x00\x00\x00\x00":
            break
        size_bytes = subdata[pos + 4 : pos + 8]
        fsize = (
            _decode_synchsafe(size_bytes)
            if version_major == 4
            else struct.unpack(">I", size_bytes)[0]
        )
        if fsize <= 0 or pos + 10 + fsize > length:
            break
        body = subdata[pos + 10 : pos + 10 + fsize]
        if fid == b"TIT2" and len(body) >= 1:
            return _decode_id3_text(body[0], body[1:]).strip()
        pos += 10 + fsize
    return ""


def parse_id3_chapters(mp3_path: str | Path) -> list[dict[str, Any]]:
    """Return a sorted list of ID3 CHAP chapters: [{index, name, start_ms, end_ms, source}]."""
    path = Path(mp3_path)
    if not path.is_file():
        return []

    try:
        with path.open("rb") as fh:
            header = fh.read(10)
            if len(header) < 10 or header[:3] != b"ID3":
                return []
            version_major = header[3]
            flags = header[5]
            tag_size = _decode_synchsafe(header[6:10])
            if tag_size <= 0 or tag_size > 10 * 1024 * 1024:
                return []
            data = fh.read(tag_size)
    except OSError:
        return []

    pos = 0
    # Skip extended header if present (bit 6 of flags)
    if flags & 0x40 and len(data) >= 4:
        ext_size = (
            _decode_synchsafe(data[:4])
            if version_major == 4
            else struct.unpack(">I", data[:4])[0]
        )
        pos = ext_size if version_major == 4 else ext_size + 4

    chapters: list[dict[str, Any]] = []
    data_len = len(data)

    while pos + 10 <= data_len:
        fid = data[pos : pos + 4]
        if fid == b"\x00\x00\x00\x00":
            break
        size_bytes = data[pos + 4 : pos + 8]
        fsize = (
            _decode_synchsafe(size_bytes)
            if version_major == 4
            else struct.unpack(">I", size_bytes)[0]
        )
        if fsize <= 0 or pos + 10 + fsize > data_len:
            break

        body = data[pos + 10 : pos + 10 + fsize]
        if fid == b"CHAP":
            nul_idx = body.find(b"\x00")
            if nul_idx != -1 and nul_idx + 17 <= len(body):
                element_id = body[:nul_idx].decode("latin-1", errors="replace")
                start_ms, end_ms = struct.unpack(">II", body[nul_idx + 1 : nul_idx + 9])
                subframes = body[nul_idx + 17 :]
                title = _extract_tit2_from_subframes(subframes, version_major)
                chapters.append(
                    {
                        "element_id": element_id,
                        "name": title or element_id,
                        "start_ms": int(start_ms),
                        "end_ms": int(end_ms),
                        "source": "id3",
                    }
                )
        pos += 10 + fsize

    chapters.sort(key=lambda c: c["start_ms"])
    for idx, chap in enumerate(chapters, start=1):
        chap["index"] = idx
        chap.pop("element_id", None)
    return chapters
