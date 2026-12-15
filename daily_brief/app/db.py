"""Lightweight SQLite database layer for Daily Brief."""

from __future__ import annotations

import json
import os
import re
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .id3_chapters import parse_id3_chapters

DATE_FILE_RE = re.compile(r"^(\d{4}-\d{2}-\d{2})-Daily-Brief\.json$")

VALID_RETENTIONS = {"1", "5", "10", "30", "60", "120", "365", "All"}

DEFAULT_SETTINGS: dict[str, str] = {
    "gdrive_client_id": "",
    "gdrive_client_secret": "",
    "gdrive_refresh_token": "",
    "gdrive_folder": "/AI/Daily Brief",
    "storage_path": "/share/daily-brief",
    "schedule_time": "06:30",
    "num_retries": "5",
    "retries_timeout": "5",
    "mp3_retention": "30",
    "last_sync_status": "never",
    "last_sync_time": "",
    "last_sync_message": "Not synced yet.",
    "podcast_enabled": "false",
    "podcast_base_url": "",
    "podcast_token": "",
    "podcast_title": "Daily Brief",
}


class Database:
    def __init__(self, db_path: str | Path, default_storage_path: str | None = None) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._default_storage = default_storage_path or DEFAULT_SETTINGS["storage_path"]
        self._init_schema()
        self._seed_defaults()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, timeout=30.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        return conn

    def _init_schema(self) -> None:
        with closing(self._connect()) as conn, conn:
            conn.execute("PRAGMA journal_mode = WAL;")
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS briefings (
                    date TEXT PRIMARY KEY,
                    day_of_week TEXT DEFAULT '',
                    location TEXT DEFAULT '',
                    weather_current TEXT DEFAULT '',
                    weather_today_forecast TEXT DEFAULT '',
                    weather_week_outlook TEXT DEFAULT '',
                    duration_seconds REAL DEFAULT 0,
                    json_filename TEXT DEFAULT '',
                    mp3_filename TEXT DEFAULT '',
                    imported_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS calendar_events (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    briefing_date TEXT NOT NULL REFERENCES briefings(date) ON DELETE CASCADE,
                    position INTEGER NOT NULL,
                    title TEXT NOT NULL,
                    start_time TEXT DEFAULT '',
                    end_time TEXT DEFAULT ''
                );

                CREATE TABLE IF NOT EXISTS items (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    briefing_date TEXT NOT NULL REFERENCES briefings(date) ON DELETE CASCADE,
                    position INTEGER NOT NULL,
                    name TEXT NOT NULL,
                    category TEXT NOT NULL DEFAULT '',
                    tags_json TEXT NOT NULL DEFAULT '[]',
                    summary TEXT NOT NULL DEFAULT '',
                    transcript TEXT NOT NULL DEFAULT '',
                    sources_json TEXT NOT NULL DEFAULT '[]',
                    start_ms INTEGER NOT NULL DEFAULT 0,
                    end_ms INTEGER NOT NULL DEFAULT 0,
                    start_timestamp TEXT DEFAULT '',
                    end_timestamp TEXT DEFAULT ''
                );

                CREATE TABLE IF NOT EXISTS chapters (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    briefing_date TEXT NOT NULL REFERENCES briefings(date) ON DELETE CASCADE,
                    chapter_index INTEGER NOT NULL,
                    name TEXT NOT NULL,
                    start_ms INTEGER NOT NULL,
                    end_ms INTEGER NOT NULL,
                    source TEXT NOT NULL DEFAULT 'json'
                );

                CREATE INDEX IF NOT EXISTS idx_items_date_pos ON items(briefing_date, position);
                CREATE INDEX IF NOT EXISTS idx_calendar_date_pos ON calendar_events(briefing_date, position);
                CREATE INDEX IF NOT EXISTS idx_chapters_date_start ON chapters(briefing_date, start_ms);
                """
            )

    def _seed_defaults(self) -> None:
        defaults = dict(DEFAULT_SETTINGS)
        defaults["storage_path"] = self._default_storage

        # Seed from Home Assistant /data/options.json if available
        ha_options = Path("/data/options.json")
        if ha_options.is_file():
            try:
                opts = json.loads(ha_options.read_text(encoding="utf-8"))
                mapping = {
                    "storage_path": "storage_path",
                    "drive_folder": "gdrive_folder",
                    "schedule_time": "schedule_time",
                    "num_retries": "num_retries",
                    "retries_timeout": "retries_timeout",
                    "mp3_retention": "mp3_retention",
                }
                for opt_key, db_key in mapping.items():
                    if opt_key in opts and opts[opt_key] is not None:
                        defaults[db_key] = str(opts[opt_key])
            except Exception:
                pass

        with closing(self._connect()) as conn, conn:
            for key, value in defaults.items():
                conn.execute(
                    "INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)",
                    (key, value),
                )

    # ── Settings ─────────────────────────────────────────────────────────────

    def get_settings(self) -> dict[str, str]:
        with closing(self._connect()) as conn, conn:
            rows = conn.execute("SELECT key, value FROM settings").fetchall()
        result = dict(DEFAULT_SETTINGS)
        result["storage_path"] = self._default_storage
        for row in rows:
            result[row["key"]] = row["value"]
        return result

    def get_setting(self, key: str, default: str = "") -> str:
        with closing(self._connect()) as conn, conn:
            row = conn.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
        return row["value"] if row else default

    def update_settings(self, updates: dict[str, Any]) -> dict[str, str]:
        allowed = set(DEFAULT_SETTINGS.keys())
        clean: dict[str, str] = {}
        for key, val in updates.items():
            if key not in allowed or val is None:
                continue
            sval = str(val).strip()
            if key == "num_retries":
                sval = str(max(0, min(10, int(float(sval)))))
            elif key == "retries_timeout":
                sval = str(max(1, min(30, int(float(sval)))))
            elif key == "mp3_retention":
                if sval not in VALID_RETENTIONS:
                    continue
            elif key == "schedule_time":
                if not re.match(r"^\d{2}:\d{2}$", sval):
                    continue
            elif key == "podcast_enabled":
                sval = "true" if sval.lower() in ("true", "1", "yes", "on") else "false"
            elif key == "podcast_base_url":
                sval = sval.rstrip("/")
            clean[key] = sval

        if clean:
            with closing(self._connect()) as conn, conn:
                for key, val in clean.items():
                    conn.execute(
                        "INSERT INTO settings(key, value) VALUES (?, ?) "
                        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                        (key, val),
                    )
        return self.get_settings()

    def set_sync_status(self, status: str, message: str) -> None:
        now = datetime.now(timezone.utc).isoformat()
        with closing(self._connect()) as conn, conn:
            for key, val in (
                ("last_sync_status", status),
                ("last_sync_time", now),
                ("last_sync_message", message),
            ):
                conn.execute(
                    "INSERT INTO settings(key, value) VALUES (?, ?) "
                    "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    (key, val),
                )

    def get_storage_dir(self) -> Path:
        raw = self.get_setting("storage_path", self._default_storage)
        p = Path(raw)
        p.mkdir(parents=True, exist_ok=True)
        return p

    # ── Ingestion ────────────────────────────────────────────────────────────

    def import_briefing_json(self, json_path: str | Path, mp3_path: str | Path | None = None) -> str:
        jpath = Path(json_path)
        data = json.loads(jpath.read_text(encoding="utf-8"))

        date_str = str(data.get("date") or "").strip()
        if not date_str:
            m = DATE_FILE_RE.match(jpath.name)
            if m:
                date_str = m.group(1)
            else:
                raise ValueError(f"Could not determine briefing date from {jpath.name}")

        if mp3_path is None:
            candidate = jpath.with_name(f"{date_str}-Daily-Brief.mp3")
            mp3_path = candidate if candidate.is_file() else None
        else:
            mp3_path = Path(mp3_path)
            if not mp3_path.is_file():
                mp3_path = None

        weather = data.get("weather") or {}
        calendar_events = data.get("calendar_events") or []
        items = data.get("items") or []

        # Prefer ID3 chapters directly from the MP3; fall back to JSON chapters/sections
        chapters: list[dict[str, Any]] = []
        if mp3_path is not None:
            chapters = parse_id3_chapters(mp3_path)
        if not chapters:
            raw_chapters = data.get("chapters") or data.get("sections") or []
            for idx, ch in enumerate(raw_chapters, start=1):
                chapters.append(
                    {
                        "index": int(ch.get("index") or idx),
                        "name": str(ch.get("title") or ch.get("name") or f"Chapter {idx}"),
                        "start_ms": int(ch.get("start_ms") or 0),
                        "end_ms": int(ch.get("end_ms") or 0),
                        "source": "json",
                    }
                )

        imported_at = datetime.now(timezone.utc).isoformat()
        mp3_name = mp3_path.name if mp3_path is not None else f"{date_str}-Daily-Brief.mp3"

        with closing(self._connect()) as conn, conn:
            conn.execute(
                """
                INSERT INTO briefings (
                    date, day_of_week, location,
                    weather_current, weather_today_forecast, weather_week_outlook,
                    duration_seconds, json_filename, mp3_filename, imported_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(date) DO UPDATE SET
                    day_of_week = excluded.day_of_week,
                    location = excluded.location,
                    weather_current = excluded.weather_current,
                    weather_today_forecast = excluded.weather_today_forecast,
                    weather_week_outlook = excluded.weather_week_outlook,
                    duration_seconds = excluded.duration_seconds,
                    json_filename = excluded.json_filename,
                    mp3_filename = excluded.mp3_filename,
                    imported_at = excluded.imported_at
                """,
                (
                    date_str,
                    str(data.get("day_of_week") or ""),
                    str(data.get("location") or ""),
                    str(weather.get("current") or ""),
                    str(weather.get("today_forecast") or ""),
                    str(weather.get("week_outlook") or ""),
                    float(data.get("duration_seconds") or 0),
                    jpath.name,
                    mp3_name,
                    imported_at,
                ),
            )

            conn.execute("DELETE FROM calendar_events WHERE briefing_date = ?", (date_str,))
            for pos, ev in enumerate(calendar_events):
                conn.execute(
                    """
                    INSERT INTO calendar_events (briefing_date, position, title, start_time, end_time)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (
                        date_str,
                        pos,
                        str(ev.get("title") or ""),
                        str(ev.get("start_time") or ""),
                        str(ev.get("end_time") or ""),
                    ),
                )

            conn.execute("DELETE FROM items WHERE briefing_date = ?", (date_str,))
            for pos, item in enumerate(items):
                tags = item.get("tags") or []
                sources = item.get("sources") or []
                conn.execute(
                    """
                    INSERT INTO items (
                        briefing_date, position, name, category, tags_json,
                        summary, transcript, sources_json,
                        start_ms, end_ms, start_timestamp, end_timestamp
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        date_str,
                        pos,
                        str(item.get("name") or f"Item {pos + 1}"),
                        str(item.get("category") or "Uncategorized"),
                        json.dumps(tags, ensure_ascii=False),
                        str(item.get("summary") or ""),
                        str(item.get("transcript") or ""),
                        json.dumps(sources, ensure_ascii=False),
                        int(item.get("start_ms") or 0),
                        int(item.get("end_ms") or 0),
                        str(item.get("start_timestamp") or ""),
                        str(item.get("end_timestamp") or ""),
                    ),
                )

            conn.execute("DELETE FROM chapters WHERE briefing_date = ?", (date_str,))
            for ch in chapters:
                conn.execute(
                    """
                    INSERT INTO chapters (briefing_date, chapter_index, name, start_ms, end_ms, source)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (
                        date_str,
                        int(ch["index"]),
                        str(ch["name"]),
                        int(ch["start_ms"]),
                        int(ch["end_ms"]),
                        str(ch.get("source") or "json"),
                    ),
                )

        return date_str

    def refresh_chapters_from_mp3(self, date_str: str, mp3_path: Path) -> int:
        chapters = parse_id3_chapters(mp3_path)
        if not chapters:
            return 0
        with closing(self._connect()) as conn, conn:
            conn.execute("DELETE FROM chapters WHERE briefing_date = ?", (date_str,))
            for ch in chapters:
                conn.execute(
                    """
                    INSERT INTO chapters (briefing_date, chapter_index, name, start_ms, end_ms, source)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (
                        date_str,
                        int(ch["index"]),
                        str(ch["name"]),
                        int(ch["start_ms"]),
                        int(ch["end_ms"]),
                        "id3",
                    ),
                )
        return len(chapters)

    def scan_storage_folder(self) -> list[str]:
        """Scan configured storage directory and import any YYYY-MM-DD-Daily-Brief.json files."""
        storage_dir = self.get_storage_dir()
        imported: list[str] = []
        if not storage_dir.is_dir():
            return imported
        for entry in sorted(storage_dir.iterdir()):
            if entry.is_file() and DATE_FILE_RE.match(entry.name):
                try:
                    d = self.import_briefing_json(entry)
                    imported.append(d)
                except Exception:
                    continue
        return imported

    # ── Queries ──────────────────────────────────────────────────────────────

    def get_mp3_path(self, date_str: str) -> Path | None:
        storage_dir = self.get_storage_dir()
        candidate = storage_dir / f"{date_str}-Daily-Brief.mp3"
        if candidate.is_file():
            return candidate
        return None

    def list_briefings(self) -> list[dict[str, Any]]:
        storage_dir = self.get_storage_dir()
        with closing(self._connect()) as conn, conn:
            rows = conn.execute(
                """
                SELECT b.date, b.day_of_week, b.location, b.duration_seconds,
                       (SELECT COUNT(*) FROM items i WHERE i.briefing_date = b.date) AS item_count
                FROM briefings b
                ORDER BY b.date DESC
                """
            ).fetchall()

        results: list[dict[str, Any]] = []
        for row in rows:
            mp3_exists = (storage_dir / f"{row['date']}-Daily-Brief.mp3").is_file()
            results.append(
                {
                    "date": row["date"],
                    "day_of_week": row["day_of_week"],
                    "location": row["location"],
                    "duration_seconds": row["duration_seconds"],
                    "item_count": row["item_count"],
                    "has_mp3": mp3_exists,
                }
            )
        return results

    def get_briefing(self, date_str: str) -> dict[str, Any] | None:
        with closing(self._connect()) as conn, conn:
            row = conn.execute("SELECT * FROM briefings WHERE date = ?", (date_str,)).fetchone()
            if not row:
                return None

            cal_rows = conn.execute(
                "SELECT title, start_time, end_time FROM calendar_events "
                "WHERE briefing_date = ? ORDER BY position ASC",
                (date_str,),
            ).fetchall()

            item_rows = conn.execute(
                "SELECT * FROM items WHERE briefing_date = ? ORDER BY position ASC",
                (date_str,),
            ).fetchall()

            chap_rows = conn.execute(
                "SELECT chapter_index, name, start_ms, end_ms, source FROM chapters "
                "WHERE briefing_date = ? ORDER BY start_ms ASC",
                (date_str,),
            ).fetchall()

        items: list[dict[str, Any]] = []
        categories: list[str] = []
        seen_cats: set[str] = set()
        tags: list[str] = []
        seen_tags: set[str] = set()

        for ir in item_rows:
            item_tags = json.loads(ir["tags_json"] or "[]")
            item_sources = json.loads(ir["sources_json"] or "[]")
            cat = ir["category"]
            if cat and cat not in seen_cats:
                seen_cats.add(cat)
                categories.append(cat)
            for t in item_tags:
                if t and t not in seen_tags:
                    seen_tags.add(t)
                    tags.append(t)

            items.append(
                {
                    "id": ir["id"],
                    "position": ir["position"],
                    "name": ir["name"],
                    "category": cat,
                    "tags": item_tags,
                    "summary": ir["summary"],
                    "transcript": ir["transcript"],
                    "sources": item_sources,
                    "start_ms": ir["start_ms"],
                    "end_ms": ir["end_ms"],
                    "start_timestamp": ir["start_timestamp"],
                    "end_timestamp": ir["end_timestamp"],
                }
            )

        chapters = [
            {
                "index": cr["chapter_index"],
                "name": cr["name"],
                "start_ms": cr["start_ms"],
                "end_ms": cr["end_ms"],
                "source": cr["source"],
            }
            for cr in chap_rows
        ]

        mp3_path = self.get_mp3_path(date_str)

        return {
            "date": row["date"],
            "day_of_week": row["day_of_week"],
            "location": row["location"],
            "weather": {
                "current": row["weather_current"],
                "today_forecast": row["weather_today_forecast"],
                "week_outlook": row["weather_week_outlook"],
            },
            "calendar_events": [
                {
                    "title": c["title"],
                    "start_time": c["start_time"],
                    "end_time": c["end_time"],
                }
                for c in cal_rows
            ],
            "duration_seconds": row["duration_seconds"],
            "has_mp3": mp3_path is not None,
            "mp3_size_bytes": mp3_path.stat().st_size if mp3_path is not None else 0,
            "categories": categories,
            "tags": tags,
            "items": items,
            "chapters": chapters,
        }

    def get_taxonomy_summary(self) -> dict[str, list[dict[str, Any]]]:
        """Aggregate all unique categories and tags across all briefings with count, first_date, last_date."""
        with closing(self._connect()) as conn:
            rows = conn.execute(
                "SELECT briefing_date, category, tags_json FROM items"
            ).fetchall()

        cat_stats: dict[str, dict[str, Any]] = {}
        tag_stats: dict[str, dict[str, Any]] = {}

        for row in rows:
            bdate = str(row["briefing_date"] or "")
            cat = str(row["category"] or "").strip()
            if cat:
                st = cat_stats.get(cat)
                if st is None:
                    cat_stats[cat] = {
                        "name": cat,
                        "count": 1,
                        "first_date": bdate,
                        "last_date": bdate,
                    }
                else:
                    st["count"] += 1
                    if bdate and bdate < st["first_date"]:
                        st["first_date"] = bdate
                    if bdate and bdate > st["last_date"]:
                        st["last_date"] = bdate

            try:
                item_tags = json.loads(row["tags_json"] or "[]")
            except Exception:
                item_tags = []
            for raw_tag in item_tags:
                tag = str(raw_tag or "").strip()
                if not tag:
                    continue
                st = tag_stats.get(tag)
                if st is None:
                    tag_stats[tag] = {
                        "name": tag,
                        "count": 1,
                        "first_date": bdate,
                        "last_date": bdate,
                    }
                else:
                    st["count"] += 1
                    if bdate and bdate < st["first_date"]:
                        st["first_date"] = bdate
                    if bdate and bdate > st["last_date"]:
                        st["last_date"] = bdate

        def _sort_recent(entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
            return sorted(entries, key=lambda e: (e["last_date"], e["name"].lower()), reverse=True)

        return {
            "categories": _sort_recent(list(cat_stats.values())),
            "tags": _sort_recent(list(tag_stats.values())),
        }

    def get_items_by_taxonomy(self, kind: str, value: str) -> list[dict[str, Any]]:
        """Return all items across all dates matching a category or tag."""
        with closing(self._connect()) as conn:
            if kind == "category":
                rows = conn.execute(
                    """
                    SELECT id, briefing_date, position, name, category, tags_json, summary, start_ms, end_ms
                    FROM items
                    WHERE category = ?
                    ORDER BY briefing_date DESC, position ASC
                    """,
                    (value,),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT id, briefing_date, position, name, category, tags_json, summary, start_ms, end_ms
                    FROM items
                    ORDER BY briefing_date DESC, position ASC
                    """
                ).fetchall()

        results: list[dict[str, Any]] = []
        for row in rows:
            item_tags = json.loads(row["tags_json"] or "[]")
            if kind == "tag" and value not in item_tags:
                continue
            results.append(
                {
                    "id": row["id"],
                    "briefing_date": row["briefing_date"],
                    "position": row["position"],
                    "name": row["name"],
                    "category": row["category"],
                    "tags": item_tags,
                    "summary": row["summary"],
                    "start_ms": row["start_ms"],
                    "end_ms": row["end_ms"],
                }
            )
        return results

    def prune_old_mp3s(self) -> list[str]:
        """Enforce mp3_retention setting (keep newest N MP3s, or All)."""
        retention = self.get_setting("mp3_retention", "30")
        if retention == "All":
            return []
        try:
            keep_count = int(retention)
        except ValueError:
            return []
        if keep_count < 1:
            return []

        storage_dir = self.get_storage_dir()
        mp3_pattern = re.compile(r"^(\d{4}-\d{2}-\d{2})-Daily-Brief\.mp3$")
        mp3_files: list[tuple[str, Path]] = []
        for entry in storage_dir.iterdir():
            if entry.is_file():
                m = mp3_pattern.match(entry.name)
                if m:
                    mp3_files.append((m.group(1), entry))

        # Sort newest date first
        mp3_files.sort(key=lambda x: x[0], reverse=True)
        removed: list[str] = []
        for _, path in mp3_files[keep_count:]:
            try:
                path.unlink()
                removed.append(path.name)
            except OSError:
                continue
        return removed
