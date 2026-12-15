# Changelog

## 1.0.3
- **[Added]** Private Podcast RSS 2.0 feed generator (with Podcasting 2.0 JSON chapters, ID3 chapters, and cover art) published to Home Assistant `/config/www/daily-brief-<secret>/` for Nabu Casa Cloud, Pocket Casts, AntennaPod, and Android Auto.
- **[Added]** Web Media Session API integration for lock-screen, Bluetooth, and steering-wheel chapter skipping and metadata.

## 1.0.2
- **[Fixed]** Casting on mobile (HA Companion App) and desktop Ingress by switching to Home Assistant's native `media_player` API (`homeassistant_api: true` + `/media` mount) with an in-app Material You Cast Device Picker modal (play/pause/stop & resume from current timestamp).

## 1.0.1
- **[Added]** Category & Tags browser page below Today with Category/Tags tabs, search, sorting (Most Recent, Oldest, A–Z, Z–A), item counts, first/most-recent dates, and item drill-down.
- **[Added]** Cast button next to the light/dark mode toggle to cast audio to nearby castable devices (Remote Playback API / AirPlay).
- **[Changed]** Updated title bar app icon to 📰.
- **[Changed]** Replaced play icon with ▶ across the audio player and item buttons.
- **[Fixed]** Audio player title marquee scrolling and conditional edge fade gradient (only shown when text overflows and scrolls, updating dynamically on chapter/title changes).
- **[Fixed]** Centered app icon and light/dark mode toggle icon within circles on mobile.
- **[Fixed]** Kept Play/Pause button width consistent on Today and Item views.

## 1.0.0
- Initial release of Daily Brief for Home Assistant.
