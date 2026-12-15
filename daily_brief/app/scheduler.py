"""Lightweight asyncio daily scheduler with retry + timeout support."""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime

from .db import Database
from .gdrive import GoogleDriveClient, GoogleDriveError
from .podcast_feed import PodcastFeedManager

logger = logging.getLogger(__name__)


class BriefingScheduler:
    def __init__(
        self,
        db: Database,
        drive: GoogleDriveClient,
        podcast: PodcastFeedManager | None = None,
    ) -> None:
        self.db = db
        self.drive = drive
        self.podcast = podcast
        self._task: asyncio.Task[None] | None = None
        self._active_run: asyncio.Task[None] | None = None
        self._last_triggered_date: str | None = None
        self._running = False

    def start(self) -> None:
        if self._task is None or self._task.done():
            self._running = True
            self._task = asyncio.create_task(self._loop(), name="daily-brief-scheduler")
            logger.info("Daily Brief scheduler started.")

    async def stop(self) -> None:
        self._running = False
        for task in (self._active_run, self._task):
            if task and not task.done():
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass

    async def _loop(self) -> None:
        while self._running:
            try:
                now = datetime.now()
                today_str = now.strftime("%Y-%m-%d")
                schedule_time = self.db.get_setting("schedule_time", "06:30")
                current_hhmm = now.strftime("%H:%M")

                if (
                    current_hhmm == schedule_time
                    and self._last_triggered_date != today_str
                    and (self._active_run is None or self._active_run.done())
                ):
                    self._last_triggered_date = today_str
                    self._active_run = asyncio.create_task(
                        self.run_scheduled_download(today_str),
                        name=f"daily-brief-sync-{today_str}",
                    )
            except Exception as exc:
                logger.exception("Scheduler tick error: %s", exc)

            await asyncio.sleep(20)

    async def run_scheduled_download(self, date_str: str) -> None:
        """Attempt to download today's JSON & MP3, retrying per settings if both are not yet present."""
        if not self.drive.is_configured():
            self.db.set_sync_status(
                "skipped",
                f"Scheduled sync for {date_str} skipped: Google Drive is not configured.",
            )
            return

        try:
            num_retries = max(0, min(10, int(self.db.get_setting("num_retries", "5"))))
        except ValueError:
            num_retries = 5
        try:
            timeout_mins = max(1, min(30, int(self.db.get_setting("retries_timeout", "5"))))
        except ValueError:
            timeout_mins = 5

        total_attempts = 1 + num_retries
        for attempt in range(1, total_attempts + 1):
            self.db.set_sync_status(
                "running",
                f"Checking Google Drive for {date_str} (attempt {attempt}/{total_attempts})...",
            )
            try:
                result = await self.drive.download_briefing_for_date(date_str)
                if result.get("found"):
                    if self.podcast is not None:
                        try:
                            self.podcast.rebuild_feed()
                        except Exception as exc:
                            logger.warning("Failed to rebuild podcast feed after sync: %s", exc)
                    pruned = result.get("pruned") or []
                    msg = f"Downloaded {date_str} briefing (JSON + MP3)."
                    if pruned:
                        msg += f" Pruned {len(pruned)} old MP3 file(s)."
                    self.db.set_sync_status("success", msg)
                    logger.info(msg)
                    return

                missing = ", ".join(result.get("missing") or [])
                if attempt < total_attempts:
                    msg = (
                        f"Attempt {attempt}/{total_attempts}: Missing {missing}. "
                        f"Retrying in {timeout_mins} minute(s)..."
                    )
                    self.db.set_sync_status("retrying", msg)
                    logger.info(msg)
                    await asyncio.sleep(timeout_mins * 60)
                else:
                    msg = (
                        f"Gave up for {date_str} after {total_attempts} attempt(s). "
                        f"Missing: {missing}."
                    )
                    self.db.set_sync_status("not_found", msg)
                    logger.warning(msg)
                    return
            except GoogleDriveError as exc:
                if attempt < total_attempts:
                    msg = (
                        f"Attempt {attempt}/{total_attempts} failed ({exc}). "
                        f"Retrying in {timeout_mins} minute(s)..."
                    )
                    self.db.set_sync_status("retrying", msg)
                    logger.warning(msg)
                    await asyncio.sleep(timeout_mins * 60)
                else:
                    self.db.set_sync_status("error", f"Sync failed for {date_str}: {exc}")
                    logger.error("Sync failed for %s: %s", date_str, exc)
                    return
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self.db.set_sync_status("error", f"Unexpected sync error: {exc}")
                logger.exception("Unexpected sync error for %s", date_str)
                return
