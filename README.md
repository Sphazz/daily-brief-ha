# Daily Brief for Home Assistant

A lightweight Home Assistant App (Add-on) that automatically downloads your daily `YYYY-MM-DD-Daily-Brief.json` and ID3-chaptered `YYYY-MM-DD-Daily-Brief.mp3` briefings from Google Drive, stores them in a fast local SQLite database, and presents them in a responsive **Google Material You** interface with Home Assistant Ingress & accent color support.

## Features

- **Google Drive Auto-Sync & Retries**: Checks your Google Drive folder (default `/AI/Daily Brief`) every morning at your chosen time (default `06:30 AM`). If both `.json` and `.mp3` are not yet available, retries automatically based on your configured **Number of Retries** (`0–10`) and **Retries Timeout** (`1–30` minutes).
- **Lightweight & Low-Spec Ready**: Built on Python `aiohttp` + `sqlite3` (WAL mode) with a pure-Python ID3v2 `CHAP` frame parser and vanilla HTML/CSS/JS frontend—minimal RAM/CPU footprint for Raspberry Pi, Home Assistant Green/Yellow, and mini PCs.
- **ID3-Chaptered Audio Player**:
  - Bottom embedded player with scrolling item/chapter title, Play/Pause, seekbar, and expandable controls (`⏮` previous chapter, `«` -10s, `»` +10s, `⏭` next chapter).
  - **Full Briefing Mode** (played from **Today**): Full-length seekbar with visual breaks for every ID3 chapter.
  - **Item Mode** (played from an **Item**): Seekbar scoped to the current item's duration that continues playing past `end_ms` and automatically resets to the beginning of the next item when it starts.
- **Material You Design**: Dark mode by default with Light mode toggle, Home Assistant accent color inheritance via Ingress, desktop 2-column layout, and mobile single-column navigation.
- **MP3 Retention**: Keep `1`, `5`, `10`, `30`, `60`, `120`, `365`, or `All` MP3 files locally while preserving all past briefings in SQLite. Missing/pruned MP3s display a one-tap **Download** button to re-fetch from Google Drive.

---

## Installing in Home Assistant

### 1. Push to GitHub
1. Create a GitHub repository (for example `https://github.com/<your-username>/daily-brief-ha`) and push this project.
2. Update `url` in `repository.yaml` and `daily_brief/config.yaml` with your GitHub repository URL.

### 2. Add Repository in Home Assistant
1. Open Home Assistant and go to **Settings → Add-ons** (or **Settings → Apps**).
2. Click **Add-on Store** (bottom-right).
3. Click the **⋮** menu (top-right) → **Repositories**.
4. Paste your GitHub repository URL (`https://github.com/<your-username>/daily-brief-ha`) and click **Add**.
5. Refresh the store, find **Daily Brief**, and click **Install**.
6. Enable **Start on boot**, **Watchdog**, and **Show in sidebar**, then click **Start**.
7. Open **Daily Brief** from the Home Assistant sidebar.

---

## Connecting Google Drive

Daily Brief uses read-only Google Drive OAuth2 (`drive.readonly`) directly from your Home Assistant instance—no third-party server required.

1. Go to the [Google Cloud Console](https://console.cloud.google.com/) and create (or select) a project.
2. Enable the **Google Drive API** (*APIs & Services → Library → Google Drive API → Enable*).
3. Configure the **OAuth consent screen** (*External* or *Internal*, add your Google account as a Test User if External).
4. Go to **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Application type: **Desktop app**
   - Copy the **Client ID** and **Client Secret**.
5. In the Daily Brief app, open **⚙ Settings**:
   - Enter your **Google Drive Folder** (default `/AI/Daily Brief`) and **Local Storage Folder** (default `/share/daily-brief`).
   - Paste your **Client ID** and **Client Secret**.
   - Click **Generate Auth Link** → **Open Google Sign-In**, approve read-only Drive access, and copy the redirected URL (`http://localhost/?code=...`) from your browser's address bar.
   - Paste it into the OAuth Helper box and click **Connect & Save Refresh Token**.
6. Click **Test Connection**, then **Save Settings**.

---

## Running Locally (Development / Testing)

Requires Python 3.10+ and `aiohttp`:

```bash
pip install -r daily_brief/requirements.txt
python -m daily_brief.app.main
```

By default, if a `./files` directory exists in the working directory (such as the included example `2026-12-14-Daily-Brief.json` and `2026-12-14-Daily-Brief.mp3`), it automatically scans and loads those briefings into `./data/daily_brief.db`. Open `http://localhost:8099` in your browser.

---

## Repository Structure

```text
daily-brief-ha/
├── repository.yaml              # Home Assistant add-on repository manifest
├── README.md                    # Setup & usage documentation
└── daily_brief/
    ├── config.yaml              # Home Assistant App/Add-on manifest (Ingress enabled)
    ├── build.yaml               # Multi-arch HA Python base images (amd64, aarch64, armv7)
    ├── Dockerfile               # Lightweight Alpine container build
    ├── requirements.txt         # Minimal dependency (aiohttp)
    ├── run.sh                   # Container entrypoint
    └── app/
        ├── main.py              # aiohttp web server, REST API & HTTP Range MP3 streaming
        ├── db.py                # SQLite schema, ingestion & MP3 retention pruning
        ├── id3_chapters.py      # Pure-Python ID3v2.3/2.4 CHAP frame parser
        ├── gdrive.py            # Async Google Drive v3 + OAuth2 client
        ├── scheduler.py         # Daily schedule & retry/timeout worker
        └── static/
            ├── index.html       # App shell & embedded audio player
            ├── styles.css       # Material You dark/light theme & HA accent colors
            └── app.js           # Navigation, Today/Item/Category/Tag/Settings views & player
```
