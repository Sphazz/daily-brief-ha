"""Private Podcast RSS 2.0 + Podcasting 2.0 JSON Chapters generator.

Publishes feed.xml, cover.png, per-day chapters JSON, and kept MP3s into
Home Assistant's /config/www/daily-brief-<secret>/ directory so Nabu Casa Cloud
serves them over HTTPS at https://<nabu-casa>/local/daily-brief-<secret>/feed.xml
for Pocket Casts, AntennaPod, and Android Auto.
"""

from __future__ import annotations

import json
import logging
import os
import secrets
import shutil
import struct
import zlib
from datetime import datetime, timezone
from email.utils import format_datetime
from pathlib import Path
from typing import Any
from xml.etree import ElementTree as ET

from .db import Database

logger = logging.getLogger(__name__)


def _make_cover_png(size: int = 512) -> bytes:
    """Generate a crisp, lightweight 512x512 Material You blue/dark PNG cover (zero Pillow dependency)."""
    # Simple clean geometric newspaper/sun-wave emblem on dark Material You background
    bg = (17, 19, 24)        # #111318
    card = (29, 33, 42)      # #1d212a
    accent = (79, 195, 247)  # #4fc3f7 (HA blue)
    white = (227, 231, 239)  # #e3e7ef

    rows = bytearray()
    cx, cy = size // 2, size // 2
    pad = size // 8
    for y in range(size):
        rows.append(0)  # PNG filter type 0 (None)
        for x in range(size):
            r, g, b = bg
            # Rounded-ish inner card
            if pad <= x < size - pad and pad <= y < size - pad:
                r, g, b = card
                # Top accent header bar inside card
                if pad + 36 <= y < pad + 92 and pad + 36 <= x < size - pad - 36:
                    r, g, b = accent
                # Three clean horizontal "briefing" lines
                elif pad + 132 <= y < pad + 156 and pad + 36 <= x < size - pad - 36:
                    r, g, b = white
                elif pad + 188 <= y < pad + 212 and pad + 36 <= x < size - pad - 96:
                    r, g, b = white
                elif pad + 244 <= y < pad + 268 and pad + 36 <= x < size - pad - 60:
                    r, g, b = white
                # Circular play badge at bottom right of card
                dx = x - (size - pad - 88)
                dy = y - (size - pad - 76)
                if dx * dx + dy * dy <= 42 * 42:
                    r, g, b = accent
            rows.extend((r, g, b))

    def _chunk(ctype: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(ctype + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + ctype + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)
    idat = zlib.compress(bytes(rows), level=6)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _chunk(b"IHDR", ihdr)
        + _chunk(b"IDAT", idat)
        + _chunk(b"IEND", b"")
    )


def _format_long_date(iso_date: str) -> str:
    try:
        dt = datetime.strptime(iso_date, "%Y-%m-%d")
        return dt.strftime("%B %d, %Y").replace(" 0", " ")
    except ValueError:
        return iso_date


def _format_mmss(ms: int) -> str:
    total = max(0, int(ms // 1000))
    return f"{total // 60:02d}:{total % 60:02d}"


class PodcastFeedManager:
    def __init__(self, db: Database, fallback_www_root: Path | None = None) -> None:
        self.db = db
        self._fallback_www_root = fallback_www_root or (Path.cwd() / "data" / "www")

    def get_www_root(self) -> Path:
        ha_config = Path("/config")
        if ha_config.is_dir():
            www = ha_config / "www"
            www.mkdir(parents=True, exist_ok=True)
            return www
        self._fallback_www_root.mkdir(parents=True, exist_ok=True)
        return self._fallback_www_root

    def ensure_token(self) -> str:
        token = self.db.get_setting("podcast_token", "").strip()
        if not token:
            token = secrets.token_urlsafe(18).replace("-", "").replace("_", "")[:24]
            self.db.update_settings({"podcast_token": token})
        return token

    def get_feed_dir(self, token: str | None = None) -> Path:
        tok = token or self.ensure_token()
        return self.get_www_root() / f"daily-brief-{tok}"

    def get_feed_url(self) -> str:
        base = self.db.get_setting("podcast_base_url", "").strip().rstrip("/")
        token = self.ensure_token()
        if not base:
            return ""
        return f"{base}/local/daily-brief-{token}/feed.xml"

    def rotate_token(self) -> str:
        old_token = self.db.get_setting("podcast_token", "").strip()
        if old_token:
            old_dir = self.get_www_root() / f"daily-brief-{old_token}"
            if old_dir.is_dir():
                shutil.rmtree(old_dir, ignore_errors=True)
        new_token = secrets.token_urlsafe(18).replace("-", "").replace("_", "")[:24]
        self.db.update_settings({"podcast_token": new_token})
        if self.db.get_setting("podcast_enabled", "false") == "true":
            self.rebuild_feed()
        return new_token

    def cleanup_disabled(self) -> None:
        token = self.db.get_setting("podcast_token", "").strip()
        if token:
            feed_dir = self.get_www_root() / f"daily-brief-{token}"
            if feed_dir.is_dir():
                shutil.rmtree(feed_dir, ignore_errors=True)

    def _stage_mp3(self, src: Path, dest: Path) -> None:
        if dest.is_file() and dest.stat().st_size == src.stat().st_size:
            return
        try:
            if dest.exists():
                dest.unlink()
            os.link(src, dest)
        except OSError:
            shutil.copy2(src, dest)

    def rebuild_feed(self) -> dict[str, Any]:
        settings = self.db.get_settings()
        if settings.get("podcast_enabled", "false") != "true":
            return {"enabled": False, "episodes": 0, "feed_url": ""}

        base_url = settings.get("podcast_base_url", "").strip().rstrip("/")
        if not base_url:
            return {
                "enabled": True,
                "episodes": 0,
                "feed_url": "",
                "warning": "Set your Home Assistant / Nabu Casa Base URL to generate the feed.",
            }

        token = self.ensure_token()
        podcast_title = settings.get("podcast_title", "Daily Brief").strip() or "Daily Brief"
        schedule_time = settings.get("schedule_time", "06:30")
        try:
            sched_h, sched_m = [int(p) for p in schedule_time.split(":")[:2]]
        except Exception:
            sched_h, sched_m = 6, 30

        feed_dir = self.get_feed_dir(token)
        feed_dir.mkdir(parents=True, exist_ok=True)
        url_prefix = f"{base_url}/local/daily-brief-{token}"

        # Ensure cover.png exists
        cover_path = feed_dir / "cover.png"
        if not cover_path.is_file():
            cover_path.write_bytes(_make_cover_png(512))

        ET.register_namespace("itunes", "http://www.itunes.com/dtds/podcast-1.0.dtd")
        ET.register_namespace("podcast", "https://podcastindex.org/namespace/1.0")
        ET.register_namespace("atom", "http://www.w3.org/2005/Atom")

        rss = ET.Element("rss", {"version": "2.0"})
        channel = ET.SubElement(rss, "channel")
        ET.SubElement(channel, "title").text = podcast_title
        ET.SubElement(channel, "link").text = base_url
        ET.SubElement(channel, "description").text = "Private Daily Briefings synced from Home Assistant."
        ET.SubElement(channel, "language").text = "en-us"
        ET.SubElement(channel, "lastBuildDate").text = format_datetime(datetime.now(timezone.utc))
        ET.SubElement(channel, "{http://www.itunes.com/dtds/podcast-1.0.dtd}author").text = "Daily Brief"
        ET.SubElement(channel, "{http://www.itunes.com/dtds/podcast-1.0.dtd}explicit").text = "false"
        ET.SubElement(channel, "{http://www.itunes.com/dtds/podcast-1.0.dtd}block").text = "yes"
        ET.SubElement(channel, "{https://podcastindex.org/namespace/1.0}locked").text = "yes"
        ET.SubElement(
            channel,
            "{http://www.itunes.com/dtds/podcast-1.0.dtd}image",
            {"href": f"{url_prefix}/cover.png"},
        )
        ET.SubElement(
            channel,
            "{http://www.w3.org/2005/Atom}link",
            {"href": f"{url_prefix}/feed.xml", "rel": "self", "type": "application/rss+xml"},
        )

        active_files: set[str] = {"feed.xml", "cover.png"}
        episode_count = 0

        for summary in self.db.list_briefings():
            date_str = summary["date"]
            mp3_src = self.db.get_mp3_path(date_str)
            if not mp3_src:
                continue

            briefing = self.db.get_briefing(date_str)
            if not briefing:
                continue

            mp3_name = mp3_src.name
            mp3_dest = feed_dir / mp3_name
            self._stage_mp3(mp3_src, mp3_dest)
            active_files.add(mp3_name)

            # Build Podcasting 2.0 JSON chapters (items + intro if applicable)
            chapters_name = f"{date_str}-chapters.json"
            json_chapters: list[dict[str, Any]] = []
            items = briefing.get("items") or []
            id3_chapters = briefing.get("chapters") or []

            if id3_chapters and items and id3_chapters[0]["start_ms"] < items[0]["start_ms"]:
                json_chapters.append(
                    {
                        "startTime": round(id3_chapters[0]["start_ms"] / 1000.0, 2),
                        "title": id3_chapters[0]["name"],
                    }
                )
            for it in items:
                json_chapters.append(
                    {
                        "startTime": round(int(it.get("start_ms") or 0) / 1000.0, 2),
                        "title": it["name"],
                    }
                )
            if not json_chapters and id3_chapters:
                for ch in id3_chapters:
                    json_chapters.append(
                        {
                            "startTime": round(int(ch.get("start_ms") or 0) / 1000.0, 2),
                            "title": ch["name"],
                        }
                    )

            chapters_payload = {"version": "1.2.0", "chapters": json_chapters}
            (feed_dir / chapters_name).write_text(
                json.dumps(chapters_payload, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
            active_files.add(chapters_name)

            # Episode description
            desc_lines: list[str] = []
            weather = briefing.get("weather") or {}
            if weather.get("today_forecast"):
                desc_lines.append(f"Weather: {weather['today_forecast']}")
            if items:
                desc_lines.append("")
                desc_lines.append("Topics:")
                for it in items:
                    ts = _format_mmss(int(it.get("start_ms") or 0))
                    desc_lines.append(f"• {ts} — {it['name']}")
            description = "\n".join(desc_lines) or f"Daily Brief for {_format_long_date(date_str)}"

            try:
                pub_dt = datetime.strptime(date_str, "%Y-%m-%d").replace(
                    hour=sched_h, minute=sched_m, tzinfo=timezone.utc
                )
            except ValueError:
                pub_dt = datetime.now(timezone.utc)

            item_el = ET.SubElement(channel, "item")
            ET.SubElement(item_el, "title").text = f"{podcast_title} — {_format_long_date(date_str)}"
            ET.SubElement(item_el, "guid", {"isPermaLink": "false"}).text = f"daily-brief-{date_str}"
            ET.SubElement(item_el, "pubDate").text = format_datetime(pub_dt)
            ET.SubElement(item_el, "description").text = description
            ET.SubElement(item_el, "{http://www.itunes.com/dtds/podcast-1.0.dtd}summary").text = description
            ET.SubElement(item_el, "{http://www.itunes.com/dtds/podcast-1.0.dtd}duration").text = str(
                int(round(float(briefing.get("duration_seconds") or 0)))
            )
            ET.SubElement(
                item_el,
                "enclosure",
                {
                    "url": f"{url_prefix}/{mp3_name}",
                    "length": str(mp3_src.stat().st_size),
                    "type": "audio/mpeg",
                },
            )
            ET.SubElement(
                item_el,
                "{https://podcastindex.org/namespace/1.0}chapters",
                {
                    "url": f"{url_prefix}/{chapters_name}",
                    "type": "application/json+chapters",
                },
            )
            episode_count += 1

        # Prune stale MP3s / chapters JSONs no longer retained
        for entry in feed_dir.iterdir():
            if entry.is_file() and entry.name not in active_files:
                try:
                    entry.unlink()
                except OSError:
                    pass

        xml_bytes = ET.tostring(rss, encoding="utf-8", xml_declaration=True)
        (feed_dir / "feed.xml").write_bytes(xml_bytes)

        return {
            "enabled": True,
            "episodes": episode_count,
            "feed_url": f"{url_prefix}/feed.xml",
        }
