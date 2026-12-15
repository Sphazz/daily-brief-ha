"""Daily Brief Home Assistant App - aiohttp web server and REST API."""

from __future__ import annotations

import asyncio
import logging
import os
import re
from datetime import datetime
from pathlib import Path
from typing import Any

from aiohttp import web

from .db import Database
from .gdrive import (
    GoogleDriveClient,
    GoogleDriveError,
    build_oauth_authorize_url,
    exchange_code_for_refresh_token,
)
from .ha_cast import CastError, HomeAssistantCaster
from .podcast_feed import PodcastFeedManager
from .scheduler import BriefingScheduler

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("daily_brief")

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
APP_DIR = Path(__file__).resolve().parent
STATIC_DIR = APP_DIR / "static"


def _resolve_paths() -> tuple[Path, str]:
    data_dir_env = os.environ.get("DAILY_BRIEF_DATA_DIR")
    if data_dir_env:
        data_dir = Path(data_dir_env)
    else:
        data_dir = Path.cwd() / "data"
    data_dir.mkdir(parents=True, exist_ok=True)

    storage_env = os.environ.get("DAILY_BRIEF_DEFAULT_STORAGE")
    if storage_env:
        default_storage = storage_env
    elif (Path.cwd() / "files").is_dir():
        default_storage = str((Path.cwd() / "files").resolve())
    else:
        default_storage = str((Path.cwd() / "daily-brief").resolve())

    return data_dir / "daily_brief.db", default_storage


def _sanitize_settings_for_client(
    settings: dict[str, str], podcast: PodcastFeedManager | None = None
) -> dict[str, Any]:
    out: dict[str, Any] = dict(settings)
    has_secret = bool(settings.get("gdrive_client_secret"))
    has_refresh = bool(settings.get("gdrive_refresh_token"))
    out["has_client_secret"] = has_secret
    out["has_refresh_token"] = has_refresh
    # Don't expose raw secrets back to browser; allow blank to keep existing
    out["gdrive_client_secret"] = ""
    out["gdrive_refresh_token"] = ""
    if podcast is not None:
        out["podcast_feed_url"] = podcast.get_feed_url()
    return out


# ── Route Handlers ───────────────────────────────────────────────────────────


STATIC_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
}


async def handle_index(request: web.Request) -> web.StreamResponse:
    return web.FileResponse(STATIC_DIR / "index.html")


async def handle_static(request: web.Request) -> web.StreamResponse:
    filename = request.match_info["filename"]
    if "/" in filename or "\\" in filename or ".." in filename:
        raise web.HTTPNotFound()
    target = STATIC_DIR / filename
    if not target.is_file():
        raise web.HTTPNotFound()
    ctype = STATIC_TYPES.get(target.suffix.lower(), "application/octet-stream")
    return web.FileResponse(target, headers={"Content-Type": ctype})


async def handle_list_briefings(request: web.Request) -> web.Response:
    db: Database = request.app["db"]
    briefings = db.list_briefings()
    return web.json_response(
        {
            "today": datetime.now().strftime("%Y-%m-%d"),
            "briefings": briefings,
        }
    )


async def handle_get_briefing(request: web.Request) -> web.Response:
    date_str = request.match_info["date"]
    if not DATE_RE.match(date_str):
        return web.json_response({"error": "Invalid date format."}, status=400)
    db: Database = request.app["db"]
    briefing = db.get_briefing(date_str)
    if not briefing:
        return web.json_response({"error": f"No briefing found for {date_str}."}, status=404)
    return web.json_response(briefing)


async def handle_audio_stream(request: web.Request) -> web.StreamResponse:
    date_str = request.match_info["date"]
    if not DATE_RE.match(date_str):
        raise web.HTTPBadRequest(text="Invalid date format.")
    db: Database = request.app["db"]
    mp3_path = db.get_mp3_path(date_str)
    if not mp3_path:
        raise web.HTTPNotFound(text="MP3 file not found.")
    return web.FileResponse(
        path=mp3_path,
        headers={
            "Content-Type": "audio/mpeg",
            "Accept-Ranges": "bytes",
            "Cache-Control": "public, max-age=3600",
        },
    )


async def handle_download_mp3(request: web.Request) -> web.Response:
    date_str = request.match_info["date"]
    if not DATE_RE.match(date_str):
        return web.json_response({"error": "Invalid date format."}, status=400)
    drive: GoogleDriveClient = request.app["drive"]
    podcast: PodcastFeedManager = request.app["podcast"]
    try:
        result = await drive.download_mp3_for_date(date_str)
        podcast.rebuild_feed()
        return web.json_response(result)
    except GoogleDriveError as exc:
        return web.json_response({"error": str(exc)}, status=400)
    except Exception as exc:
        logger.exception("Error downloading MP3 for %s", date_str)
        return web.json_response({"error": f"Download failed: {exc}"}, status=500)


async def handle_get_settings(request: web.Request) -> web.Response:
    db: Database = request.app["db"]
    podcast: PodcastFeedManager = request.app["podcast"]
    return web.json_response(_sanitize_settings_for_client(db.get_settings(), podcast))


async def handle_update_settings(request: web.Request) -> web.Response:
    db: Database = request.app["db"]
    podcast: PodcastFeedManager = request.app["podcast"]
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"error": "Invalid JSON body."}, status=400)

    if not isinstance(body, dict):
        return web.json_response({"error": "JSON object expected."}, status=400)

    # Preserve existing secrets if frontend sends empty string (unless explicitly cleared)
    updates = dict(body)
    for secret_key in ("gdrive_client_secret", "gdrive_refresh_token"):
        if secret_key in updates and str(updates[secret_key]).strip() == "":
            if not body.get(f"clear_{secret_key}"):
                updates.pop(secret_key, None)

    prev_storage = db.get_setting("storage_path")
    updated = db.update_settings(updates)

    imported: list[str] = []
    if updated.get("storage_path") != prev_storage:
        imported = db.scan_storage_folder()

    pruned = db.prune_old_mp3s()
    if updated.get("podcast_enabled") == "true":
        podcast_info = podcast.rebuild_feed()
    else:
        podcast.cleanup_disabled()
        podcast_info = {"enabled": False, "episodes": 0, "feed_url": ""}

    resp = _sanitize_settings_for_client(updated, podcast)
    resp["imported_dates"] = imported
    resp["pruned_mp3s"] = pruned
    resp["podcast"] = podcast_info
    return web.json_response(resp)


async def handle_gdrive_auth_url(request: web.Request) -> web.Response:
    db: Database = request.app["db"]
    try:
        body = await request.json()
    except Exception:
        body = {}
    client_id = str(body.get("client_id") or db.get_setting("gdrive_client_id")).strip()
    if not client_id:
        return web.json_response({"error": "Enter your Google OAuth Client ID first."}, status=400)
    return web.json_response({"auth_url": build_oauth_authorize_url(client_id)})


async def handle_gdrive_exchange_code(request: web.Request) -> web.Response:
    db: Database = request.app["db"]
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"error": "Invalid JSON body."}, status=400)

    client_id = str(body.get("client_id") or db.get_setting("gdrive_client_id")).strip()
    client_secret = str(body.get("client_secret") or db.get_setting("gdrive_client_secret")).strip()
    code = str(body.get("code") or "").strip()

    if not client_id or not client_secret:
        return web.json_response(
            {"error": "Both Client ID and Client Secret are required."}, status=400
        )
    try:
        tokens = await exchange_code_for_refresh_token(client_id, client_secret, code)
    except GoogleDriveError as exc:
        return web.json_response({"error": str(exc)}, status=400)

    refresh_token = tokens.get("refresh_token")
    if not refresh_token:
        return web.json_response(
            {
                "error": (
                    "Google did not return a refresh_token. "
                    "Revoke prior app access in your Google Account and retry authorization."
                )
            },
            status=400,
        )

    db.update_settings(
        {
            "gdrive_client_id": client_id,
            "gdrive_client_secret": client_secret,
            "gdrive_refresh_token": refresh_token,
        }
    )
    return web.json_response({"ok": True, "message": "Google Drive connected and refresh token saved."})


async def handle_gdrive_test(request: web.Request) -> web.Response:
    drive: GoogleDriveClient = request.app["drive"]
    try:
        result = await drive.test_connection()
        return web.json_response(result)
    except GoogleDriveError as exc:
        return web.json_response({"ok": False, "error": str(exc)}, status=400)
    except Exception as exc:
        return web.json_response({"ok": False, "error": str(exc)}, status=500)


async def handle_sync_now(request: web.Request) -> web.Response:
    db: Database = request.app["db"]
    drive: GoogleDriveClient = request.app["drive"]
    podcast: PodcastFeedManager = request.app["podcast"]
    try:
        body = await request.json()
    except Exception:
        body = {}

    mode = str(body.get("mode") or "all")
    try:
        if mode == "today":
            today_str = datetime.now().strftime("%Y-%m-%d")
            db.set_sync_status("running", f"Syncing {today_str} from Google Drive...")
            res = await drive.download_briefing_for_date(today_str)
            if res.get("found"):
                db.set_sync_status("success", f"Downloaded {today_str} briefing.")
                podcast.rebuild_feed()
            else:
                missing = ", ".join(res.get("missing") or [])
                db.set_sync_status("not_found", f"Today's files not ready yet. Missing: {missing}")
            return web.json_response(res)
        else:
            db.set_sync_status("running", "Syncing briefings from Google Drive...")
            res = await drive.sync_all_missing()
            imp = res.get("imported") or []
            msg = (
                f"Sync complete. Imported {len(imp)} briefing(s) ({res.get('remote_count', 0)} found on Drive)."
            )
            db.set_sync_status("success", msg)
            podcast.rebuild_feed()
            return web.json_response(res)
    except GoogleDriveError as exc:
        db.set_sync_status("error", str(exc))
        return web.json_response({"error": str(exc)}, status=400)
    except Exception as exc:
        db.set_sync_status("error", str(exc))
        logger.exception("Manual sync error")
        return web.json_response({"error": str(exc)}, status=500)


async def handle_scan_local(request: web.Request) -> web.Response:
    db: Database = request.app["db"]
    podcast: PodcastFeedManager = request.app["podcast"]
    imported = db.scan_storage_folder()
    pruned = db.prune_old_mp3s()
    podcast.rebuild_feed()
    return web.json_response(
        {
            "ok": True,
            "imported": imported,
            "pruned": pruned,
            "total": len(db.list_briefings()),
        }
    )


async def handle_podcast_rebuild(request: web.Request) -> web.Response:
    podcast: PodcastFeedManager = request.app["podcast"]
    return web.json_response(podcast.rebuild_feed())


async def handle_podcast_rotate(request: web.Request) -> web.Response:
    podcast: PodcastFeedManager = request.app["podcast"]
    podcast.rotate_token()
    return web.json_response(
        {
            "ok": True,
            "feed_url": podcast.get_feed_url(),
        }
    )


async def handle_taxonomy_summary(request: web.Request) -> web.Response:
    db: Database = request.app["db"]
    return web.json_response(db.get_taxonomy_summary())


async def handle_taxonomy_items(request: web.Request) -> web.Response:
    kind = str(request.query.get("kind") or "").strip().lower()
    value = str(request.query.get("value") or "").strip()
    if kind not in ("category", "tag") or not value:
        return web.json_response({"error": "Provide kind ('category' or 'tag') and value."}, status=400)
    db: Database = request.app["db"]
    items = db.get_items_by_taxonomy(kind, value)
    return web.json_response({"kind": kind, "value": value, "items": items})


async def handle_cast_devices(request: web.Request) -> web.Response:
    caster: HomeAssistantCaster = request.app["caster"]
    try:
        return web.json_response(await caster.list_devices())
    except CastError as exc:
        return web.json_response({"available": False, "error": str(exc), "devices": []}, status=400)
    except Exception as exc:
        logger.exception("Error listing HA cast devices")
        return web.json_response({"available": False, "error": str(exc), "devices": []}, status=500)


async def handle_cast_play(request: web.Request) -> web.Response:
    caster: HomeAssistantCaster = request.app["caster"]
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"error": "Invalid JSON body."}, status=400)

    entity_id = str(body.get("entity_id") or "").strip()
    date_str = str(body.get("date") or "").strip()
    position = float(body.get("position_seconds") or 0)
    title = str(body.get("title") or "").strip()

    if not entity_id or not DATE_RE.match(date_str):
        return web.json_response({"error": "entity_id and valid date are required."}, status=400)
    try:
        result = await caster.play(entity_id, date_str, position_seconds=position, title=title)
        return web.json_response(result)
    except CastError as exc:
        return web.json_response({"error": str(exc)}, status=400)
    except Exception as exc:
        logger.exception("Error casting to %s", entity_id)
        return web.json_response({"error": str(exc)}, status=500)


async def handle_cast_control(request: web.Request) -> web.Response:
    caster: HomeAssistantCaster = request.app["caster"]
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"error": "Invalid JSON body."}, status=400)

    entity_id = str(body.get("entity_id") or "").strip()
    action = str(body.get("action") or "").strip()
    position = body.get("position_seconds")
    if not entity_id or not action:
        return web.json_response({"error": "entity_id and action are required."}, status=400)
    try:
        result = await caster.control(entity_id, action, position_seconds=position)
        return web.json_response(result)
    except CastError as exc:
        return web.json_response({"error": str(exc)}, status=400)
    except Exception as exc:
        logger.exception("Error controlling cast device %s", entity_id)
        return web.json_response({"error": str(exc)}, status=500)


async def handle_health(request: web.Request) -> web.Response:
    return web.json_response({"status": "ok"})


# ── App Lifecycle ────────────────────────────────────────────────────────────


async def _on_startup(app: web.Application) -> None:
    db: Database = app["db"]
    podcast: PodcastFeedManager = app["podcast"]
    imported = db.scan_storage_folder()
    if imported:
        logger.info("Scanned local folder and loaded %d briefing(s): %s", len(imported), imported)
    if db.get_setting("podcast_enabled", "false") == "true":
        info = podcast.rebuild_feed()
        logger.info("Podcast RSS feed ready (%d episode(s)).", info.get("episodes", 0))
    scheduler: BriefingScheduler = app["scheduler"]
    scheduler.start()


async def _on_cleanup(app: web.Application) -> None:
    scheduler: BriefingScheduler = app["scheduler"]
    await scheduler.stop()


def create_app() -> web.Application:
    db_path, default_storage = _resolve_paths()
    db = Database(db_path, default_storage_path=default_storage)
    drive = GoogleDriveClient(db)
    caster = HomeAssistantCaster(db)
    podcast = PodcastFeedManager(db, fallback_www_root=db_path.parent / "www")
    scheduler = BriefingScheduler(db, drive, podcast=podcast)

    app = web.Application()
    app["db"] = db
    app["drive"] = drive
    app["caster"] = caster
    app["podcast"] = podcast
    app["scheduler"] = scheduler

    app.on_startup.append(_on_startup)
    app.on_cleanup.append(_on_cleanup)

    app.router.add_get("/", handle_index)
    app.router.add_get("/static/{filename}", handle_static)

    app.router.add_get("/api/health", handle_health)
    app.router.add_get("/api/briefings", handle_list_briefings)
    app.router.add_get("/api/briefings/{date}", handle_get_briefing)
    app.router.add_get("/api/briefings/{date}/audio", handle_audio_stream)
    app.router.add_post("/api/briefings/{date}/download-mp3", handle_download_mp3)

    app.router.add_get("/api/taxonomy", handle_taxonomy_summary)
    app.router.add_get("/api/taxonomy/items", handle_taxonomy_items)

    app.router.add_get("/api/cast/devices", handle_cast_devices)
    app.router.add_post("/api/cast/play", handle_cast_play)
    app.router.add_post("/api/cast/control", handle_cast_control)

    app.router.add_post("/api/podcast/rebuild", handle_podcast_rebuild)
    app.router.add_post("/api/podcast/rotate", handle_podcast_rotate)

    app.router.add_get("/api/settings", handle_get_settings)
    app.router.add_put("/api/settings", handle_update_settings)

    app.router.add_post("/api/gdrive/auth-url", handle_gdrive_auth_url)
    app.router.add_post("/api/gdrive/exchange-code", handle_gdrive_exchange_code)
    app.router.add_post("/api/gdrive/test", handle_gdrive_test)

    app.router.add_post("/api/sync/now", handle_sync_now)
    app.router.add_post("/api/sync/scan", handle_scan_local)

    return app


def main() -> None:
    host = os.environ.get("DAILY_BRIEF_HOST", "0.0.0.0")
    port = int(os.environ.get("DAILY_BRIEF_PORT", "8099"))
    logger.info("Starting Daily Brief server on http://%s:%d", host, port)
    web.run_app(create_app(), host=host, port=port, print=None)


if __name__ == "__main__":
    main()
