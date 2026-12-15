"""Home Assistant Core media_player casting support for Daily Brief.

Uses the Home Assistant Supervisor API (SUPERVISOR_TOKEN) so casting works
reliably across mobile Companion Apps, desktop browsers, and HA Ingress
to any Chromecast, Google Nest, Sonos, AirPlay, or DLNA media_player.
"""

from __future__ import annotations

import asyncio
import logging
import os
import shutil
from pathlib import Path
from typing import Any

import aiohttp

from .db import Database

logger = logging.getLogger(__name__)

HA_CORE_API = "http://supervisor/core/api"
# Home Assistant MediaPlayerEntityFeature.SEEK = 2
FEATURE_SEEK = 2


class CastError(RuntimeError):
    """Raised when casting via Home Assistant fails."""


class HomeAssistantCaster:
    def __init__(self, db: Database) -> None:
        self.db = db

    @staticmethod
    def _get_token() -> str:
        return os.environ.get("SUPERVISOR_TOKEN", "").strip()

    def is_available(self) -> bool:
        return bool(self._get_token())

    def _headers(self) -> dict[str, str]:
        token = self._get_token()
        if not token:
            raise CastError(
                "Home Assistant Supervisor API is not available in this environment."
            )
        return {
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        }

    async def list_devices(self) -> dict[str, Any]:
        if not self.is_available():
            return {
                "available": False,
                "reason": "Not running inside Home Assistant Add-on environment.",
                "devices": [],
            }

        timeout = aiohttp.ClientTimeout(total=15)
        async with aiohttp.ClientSession(timeout=timeout) as session:
            async with session.get(f"{HA_CORE_API}/states", headers=self._headers()) as resp:
                if resp.status != 200:
                    text = await resp.text()
                    raise CastError(f"Failed to query Home Assistant devices ({resp.status}): {text[:200]}")
                states = await resp.json()

        devices: list[dict[str, Any]] = []
        for st in states:
            entity_id = str(st.get("entity_id") or "")
            if not entity_id.startswith("media_player."):
                continue
            state_val = str(st.get("state") or "unknown")
            if state_val == "unavailable":
                continue
            attrs = st.get("attributes") or {}
            friendly = str(attrs.get("friendly_name") or entity_id)
            features = int(attrs.get("supported_features") or 0)
            devices.append(
                {
                    "entity_id": entity_id,
                    "name": friendly,
                    "state": state_val,
                    "media_title": str(attrs.get("media_title") or ""),
                    "supports_seek": bool(features & FEATURE_SEEK),
                }
            )

        # Sort active/idle devices first, then alphabetically by friendly name
        def _sort_key(d: dict[str, Any]) -> tuple[int, str]:
            rank = 0 if d["state"] in ("playing", "paused", "idle", "on") else 1
            return (rank, d["name"].lower())

        devices.sort(key=_sort_key)
        return {"available": True, "devices": devices}

    @staticmethod
    def _stage_mp3_for_ha(mp3_path: Path) -> str:
        """Ensure MP3 is accessible to Home Assistant Core media_player.play_media.

        Prefers /media/daily-brief (via media-source://media_source/local/...) so HA signs
        the URL automatically for Chromecast/Nest/Sonos; falls back to /config/www/daily-brief.
        """
        media_root = Path("/media")
        if media_root.is_dir():
            dest_dir = media_root / "daily-brief"
            dest_dir.mkdir(parents=True, exist_ok=True)
            dest = dest_dir / mp3_path.name
            if not dest.is_file() or dest.stat().st_size != mp3_path.stat().st_size:
                shutil.copy2(mp3_path, dest)
            return f"media-source://media_source/local/daily-brief/{mp3_path.name}"

        config_root = Path("/config")
        if config_root.is_dir():
            dest_dir = config_root / "www" / "daily-brief"
            dest_dir.mkdir(parents=True, exist_ok=True)
            dest = dest_dir / mp3_path.name
            if not dest.is_file() or dest.stat().st_size != mp3_path.stat().st_size:
                shutil.copy2(mp3_path, dest)
            return f"/local/daily-brief/{mp3_path.name}"

        raise CastError("Neither /media nor /config is mounted for Home Assistant media playback.")

    async def _call_service(self, service: str, payload: dict[str, Any]) -> None:
        timeout = aiohttp.ClientTimeout(total=20)
        url = f"{HA_CORE_API}/services/media_player/{service}"
        async with aiohttp.ClientSession(timeout=timeout) as session:
            async with session.post(url, headers=self._headers(), json=payload) as resp:
                if resp.status not in (200, 201):
                    text = await resp.text()
                    raise CastError(
                        f"Home Assistant media_player.{service} failed ({resp.status}): {text[:200]}"
                    )

    async def play(
        self,
        entity_id: str,
        date_str: str,
        position_seconds: float = 0.0,
        title: str = "",
    ) -> dict[str, Any]:
        mp3_path = self.db.get_mp3_path(date_str)
        if not mp3_path:
            raise CastError(f"MP3 file for {date_str} is not downloaded locally.")

        media_content_id = self._stage_mp3_for_ha(mp3_path)
        payload: dict[str, Any] = {
            "entity_id": entity_id,
            "media_content_id": media_content_id,
            "media_content_type": "audio/mpeg",
            "extra": {
                "title": title or f"Daily Brief - {date_str}",
            },
        }
        await self._call_service("play_media", payload)

        # If resuming mid-briefing, seek after the device starts loading
        if position_seconds and position_seconds > 2:
            asyncio.create_task(self._delayed_seek(entity_id, float(position_seconds)))

        return {
            "ok": True,
            "entity_id": entity_id,
            "media_content_id": media_content_id,
        }

    async def _delayed_seek(self, entity_id: str, position_seconds: float) -> None:
        try:
            await asyncio.sleep(1.5)
            await self._call_service(
                "media_seek",
                {"entity_id": entity_id, "seek_position": position_seconds},
            )
        except Exception as exc:
            logger.debug("Optional cast seek skipped for %s: %s", entity_id, exc)

    async def control(
        self, entity_id: str, action: str, position_seconds: float | None = None
    ) -> dict[str, Any]:
        service_map = {
            "play": "media_play",
            "pause": "media_pause",
            "play_pause": "media_play_pause",
            "stop": "media_stop",
            "seek": "media_seek",
        }
        service = service_map.get(action)
        if not service:
            raise CastError(f"Unsupported cast action: {action}")

        payload: dict[str, Any] = {"entity_id": entity_id}
        if action == "seek":
            payload["seek_position"] = float(position_seconds or 0)

        await self._call_service(service, payload)
        return {"ok": True, "entity_id": entity_id, "action": action}
