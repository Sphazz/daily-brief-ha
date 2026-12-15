"""Lightweight async Google Drive v3 client using aiohttp + OAuth2."""

from __future__ import annotations

import logging
import re
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlencode, urlparse

import aiohttp

from .db import Database

logger = logging.getLogger(__name__)

TOKEN_URL = "https://oauth2.googleapis.com/token"
AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
DRIVE_FILES_URL = "https://www.googleapis.com/drive/v3/files"
DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.readonly"
DEFAULT_REDIRECT_URI = "http://localhost"

DATE_JSON_RE = re.compile(r"^(\d{4}-\d{2}-\d{2})-Daily-Brief\.json$")


class GoogleDriveError(RuntimeError):
    """Raised when Google Drive API authentication or file transfer fails."""


def build_oauth_authorize_url(client_id: str, redirect_uri: str = DEFAULT_REDIRECT_URI) -> str:
    params = {
        "client_id": client_id.strip(),
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": DRIVE_SCOPE,
        "access_type": "offline",
        "prompt": "consent",
    }
    return f"{AUTH_URL}?{urlencode(params)}"


def extract_auth_code(raw_input: str) -> str:
    """Accept either a bare authorization code or the full http://localhost/?code=... URL."""
    text = raw_input.strip()
    if text.startswith("http://") or text.startswith("https://"):
        parsed = urlparse(text)
        qs = parse_qs(parsed.query)
        if "code" in qs and qs["code"]:
            return qs["code"][0]
    return text


async def exchange_code_for_refresh_token(
    client_id: str,
    client_secret: str,
    code_or_url: str,
    redirect_uri: str = DEFAULT_REDIRECT_URI,
) -> dict[str, Any]:
    code = extract_auth_code(code_or_url)
    if not code:
        raise GoogleDriveError("Authorization code is empty.")

    payload = {
        "client_id": client_id.strip(),
        "client_secret": client_secret.strip(),
        "code": code,
        "grant_type": "authorization_code",
        "redirect_uri": redirect_uri,
    }
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=30)) as session:
        async with session.post(TOKEN_URL, data=payload) as resp:
            body = await resp.json(content_type=None)
            if resp.status != 200:
                err = body.get("error_description") or body.get("error") or str(body)
                raise GoogleDriveError(f"OAuth token exchange failed: {err}")
            return body


class GoogleDriveClient:
    def __init__(self, db: Database) -> None:
        self.db = db

    def _get_credentials(self) -> tuple[str, str, str, str]:
        s = self.db.get_settings()
        client_id = s.get("gdrive_client_id", "").strip()
        client_secret = s.get("gdrive_client_secret", "").strip()
        refresh_token = s.get("gdrive_refresh_token", "").strip()
        folder = s.get("gdrive_folder", "/AI/Daily Brief").strip() or "/AI/Daily Brief"
        return client_id, client_secret, refresh_token, folder

    def is_configured(self) -> bool:
        cid, csec, rtok, _ = self._get_credentials()
        return bool(cid and csec and rtok)

    async def _get_access_token(self, session: aiohttp.ClientSession) -> str:
        cid, csec, rtok, _ = self._get_credentials()
        if not (cid and csec and rtok):
            raise GoogleDriveError(
                "Google Drive is not configured. Add Client ID, Client Secret, and Refresh Token in Settings."
            )
        payload = {
            "client_id": cid,
            "client_secret": csec,
            "refresh_token": rtok,
            "grant_type": "refresh_token",
        }
        async with session.post(TOKEN_URL, data=payload) as resp:
            body = await resp.json(content_type=None)
            if resp.status != 200 or "access_token" not in body:
                err = body.get("error_description") or body.get("error") or str(body)
                raise GoogleDriveError(f"Failed to refresh Google Drive token: {err}")
            return str(body["access_token"])

    @staticmethod
    def _escape_query(value: str) -> str:
        return value.replace("\\", "\\\\").replace("'", "\\'")

    async def _resolve_folder_id(
        self, session: aiohttp.ClientSession, headers: dict[str, str], folder_path: str
    ) -> str:
        cleaned = folder_path.strip()
        if not cleaned or cleaned == "/":
            return "root"

        # Allow direct Google Drive folder ID prefixed with "id:"
        if cleaned.startswith("id:"):
            return cleaned[3:].strip()

        parts = [p for p in cleaned.strip("/").split("/") if p]
        parent_id = "root"
        for part in parts:
            q = (
                f"name = '{self._escape_query(part)}' "
                f"and mimeType = 'application/vnd.google-apps.folder' "
                f"and '{parent_id}' in parents and trashed = false"
            )
            params = {
                "q": q,
                "fields": "files(id, name)",
                "pageSize": "5",
                "supportsAllDrives": "true",
                "includeItemsFromAllDrives": "true",
            }
            async with session.get(DRIVE_FILES_URL, headers=headers, params=params) as resp:
                body = await resp.json(content_type=None)
                if resp.status != 200:
                    raise GoogleDriveError(f"Drive API error while resolving '{part}': {body}")
                files = body.get("files") or []
                if not files:
                    raise GoogleDriveError(
                        f"Google Drive folder not found: '{folder_path}' (missing segment '{part}')"
                    )
                parent_id = files[0]["id"]
        return parent_id

    async def _list_folder_files(
        self, session: aiohttp.ClientSession, headers: dict[str, str], folder_id: str
    ) -> dict[str, dict[str, Any]]:
        q = f"'{folder_id}' in parents and trashed = false"
        files_by_name: dict[str, dict[str, Any]] = {}
        page_token: str | None = None

        while True:
            params: dict[str, str] = {
                "q": q,
                "fields": "nextPageToken, files(id, name, size, modifiedTime)",
                "pageSize": "200",
                "supportsAllDrives": "true",
                "includeItemsFromAllDrives": "true",
            }
            if page_token:
                params["pageToken"] = page_token
            async with session.get(DRIVE_FILES_URL, headers=headers, params=params) as resp:
                body = await resp.json(content_type=None)
                if resp.status != 200:
                    raise GoogleDriveError(f"Drive API error listing folder: {body}")
                for f in body.get("files") or []:
                    files_by_name[f["name"]] = f
                page_token = body.get("nextPageToken")
                if not page_token:
                    break
        return files_by_name

    async def _download_file(
        self,
        session: aiohttp.ClientSession,
        headers: dict[str, str],
        file_id: str,
        dest_path: Path,
    ) -> Path:
        dest_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = dest_path.with_suffix(dest_path.suffix + ".part")
        url = f"{DRIVE_FILES_URL}/{file_id}"
        params = {"alt": "media", "supportsAllDrives": "true"}

        async with session.get(url, headers=headers, params=params) as resp:
            if resp.status != 200:
                text = await resp.text()
                raise GoogleDriveError(f"Failed to download {dest_path.name} ({resp.status}): {text[:200]}")
            with tmp_path.open("wb") as fh:
                async for chunk in resp.content.iter_chunked(65536):
                    fh.write(chunk)

        tmp_path.replace(dest_path)
        return dest_path

    async def test_connection(self) -> dict[str, Any]:
        _, _, _, folder_path = self._get_credentials()
        timeout = aiohttp.ClientTimeout(total=30)
        async with aiohttp.ClientSession(timeout=timeout) as session:
            token = await self._get_access_token(session)
            headers = {"Authorization": f"Bearer {token}"}
            folder_id = await self._resolve_folder_id(session, headers, folder_path)
            files = await self._list_folder_files(session, headers, folder_id)
            json_count = sum(1 for name in files if DATE_JSON_RE.match(name))
            mp3_count = sum(1 for name in files if name.endswith("-Daily-Brief.mp3"))
            return {
                "ok": True,
                "folder": folder_path,
                "folder_id": folder_id,
                "json_files": json_count,
                "mp3_files": mp3_count,
            }

    async def download_briefing_for_date(self, date_str: str) -> dict[str, Any]:
        """Download BOTH YYYY-MM-DD-Daily-Brief.json and .mp3 for `date_str`.

        Returns {'found': bool, 'date': date_str, 'downloaded': [...], 'pruned': [...]}.
        If either file does not exist yet on Drive, returns found=False without partial import.
        """
        _, _, _, folder_path = self._get_credentials()
        json_name = f"{date_str}-Daily-Brief.json"
        mp3_name = f"{date_str}-Daily-Brief.mp3"
        storage_dir = self.db.get_storage_dir()

        timeout = aiohttp.ClientTimeout(total=300)
        async with aiohttp.ClientSession(timeout=timeout) as session:
            token = await self._get_access_token(session)
            headers = {"Authorization": f"Bearer {token}"}
            folder_id = await self._resolve_folder_id(session, headers, folder_path)
            files = await self._list_folder_files(session, headers, folder_id)

            json_meta = files.get(json_name)
            mp3_meta = files.get(mp3_name)
            if not json_meta or not mp3_meta:
                missing = []
                if not json_meta:
                    missing.append(json_name)
                if not mp3_meta:
                    missing.append(mp3_name)
                return {"found": False, "date": date_str, "missing": missing}

            downloaded: list[str] = []
            json_dest = storage_dir / json_name
            mp3_dest = storage_dir / mp3_name

            await self._download_file(session, headers, json_meta["id"], json_dest)
            downloaded.append(json_name)

            await self._download_file(session, headers, mp3_meta["id"], mp3_dest)
            downloaded.append(mp3_name)

        self.db.import_briefing_json(json_dest, mp3_dest)
        pruned = self.db.prune_old_mp3s()
        return {
            "found": True,
            "date": date_str,
            "downloaded": downloaded,
            "pruned": pruned,
        }

    async def download_mp3_for_date(self, date_str: str) -> dict[str, Any]:
        """Re-download only the MP3 file for a specific date (and refresh ID3 chapters)."""
        _, _, _, folder_path = self._get_credentials()
        mp3_name = f"{date_str}-Daily-Brief.mp3"
        storage_dir = self.db.get_storage_dir()

        timeout = aiohttp.ClientTimeout(total=300)
        async with aiohttp.ClientSession(timeout=timeout) as session:
            token = await self._get_access_token(session)
            headers = {"Authorization": f"Bearer {token}"}
            folder_id = await self._resolve_folder_id(session, headers, folder_path)
            files = await self._list_folder_files(session, headers, folder_id)

            mp3_meta = files.get(mp3_name)
            if not mp3_meta:
                raise GoogleDriveError(f"{mp3_name} was not found in Google Drive folder '{folder_path}'.")

            mp3_dest = storage_dir / mp3_name
            await self._download_file(session, headers, mp3_meta["id"], mp3_dest)

        chapters_updated = self.db.refresh_chapters_from_mp3(date_str, mp3_dest)
        return {
            "ok": True,
            "date": date_str,
            "file": mp3_name,
            "chapters_updated": chapters_updated,
        }

    async def sync_all_missing(self) -> dict[str, Any]:
        """Download any briefings in Google Drive not yet imported locally, respecting MP3 retention."""
        _, _, _, folder_path = self._get_credentials()
        storage_dir = self.db.get_storage_dir()
        existing_dates = {b["date"] for b in self.db.list_briefings()}

        timeout = aiohttp.ClientTimeout(total=600)
        async with aiohttp.ClientSession(timeout=timeout) as session:
            token = await self._get_access_token(session)
            headers = {"Authorization": f"Bearer {token}"}
            folder_id = await self._resolve_folder_id(session, headers, folder_path)
            files = await self._list_folder_files(session, headers, folder_id)

            remote_dates: list[str] = []
            for fname in files:
                m = DATE_JSON_RE.match(fname)
                if m:
                    remote_dates.append(m.group(1))
            remote_dates.sort(reverse=True)

            retention = self.db.get_setting("mp3_retention", "30")
            keep_limit = None if retention == "All" else int(retention)

            imported: list[str] = []
            for idx, d in enumerate(remote_dates):
                json_name = f"{d}-Daily-Brief.json"
                mp3_name = f"{d}-Daily-Brief.mp3"
                json_dest = storage_dir / json_name
                mp3_dest = storage_dir / mp3_name

                need_json = (d not in existing_dates) or (not json_dest.is_file())
                within_retention = keep_limit is None or idx < keep_limit
                need_mp3 = within_retention and (mp3_name in files) and (not mp3_dest.is_file())

                if need_json:
                    await self._download_file(session, headers, files[json_name]["id"], json_dest)
                if need_mp3:
                    await self._download_file(session, headers, files[mp3_name]["id"], mp3_dest)
                if need_json or need_mp3:
                    self.db.import_briefing_json(json_dest, mp3_dest if mp3_dest.is_file() else None)
                    imported.append(d)

        pruned = self.db.prune_old_mp3s()
        return {
            "ok": True,
            "remote_count": len(remote_dates),
            "imported": imported,
            "pruned": pruned,
        }
