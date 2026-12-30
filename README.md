# Custom Media Card

A dark glass Home Assistant media player card with adaptive sizing, automatic speaker discovery, and a built-in full-size Media view for Music Assistant (Browse, Queue, and Speakers & rooms) — no separate dashboard required.

![Wide Layout](docs/images/layout-wide.png)

## Features

- **Full-size Media view built in** — Tap the album artwork (or Browse / Queue buttons) to open a full-screen 3-column Media view with a Now Playing rail, Browse / Queue / Speakers & rooms tabs, and a clear Back / Close button (or Escape).
- **Rich Music Assistant browsing** — Search across all providers or your library, switch between **Artists**, **Albums**, **Songs**, **Playlists**, and **Radio**, filter by **All sources / Library / Favorites**, sort by **A to Z**, **Recently added**, **Recently played**, **Most played**, or **Random**, drill into artists/albums/playlists, and use per-track queue menus (**Play now**, **Play next**, **Add to queue**, **Replace queue**).
- **Full queue view & Track Info** — Paginated queue via official `music_assistant.get_queue` (`limit`/`offset`) with **Now playing** / **Up next** markers, **Clear queue**, audio quality & source readout, and one-tap favorites when your player exposes a favorite button entity.
- **Automatic speaker discovery & room grouping** — Every available speaker is auto-discovered with zero speaker configuration needed. In the full-size view, speakers are grouped by Home Assistant Area with per-speaker volume sliders, join/leave grouping, and a collapsible list of unavailable speakers.
- **Adaptive responsive sizing** — Automatically adapts across wide, compact, stacked, and 1-row strip dashboard slots. When a card is too small to fit all available speakers cleanly, the inline speaker list hides automatically so you can tap the artwork for the full-size view.
- **Works with or without Music Assistant** — Uses official Home Assistant and `music_assistant` actions only (no direct ingress) and falls back cleanly to standard `media_player` controls and `media_player/browse_media`.

## Screenshots

### Full-Size Media View — Browse & Speakers
![Full-Size Browse View](docs/images/fullsize-browse.png)

### Full-Size Media View — Queue
![Full-Size Queue View](docs/images/fullsize-queue.png)

### Adaptive Responsive Layouts
![Responsive Layouts](docs/images/responsive-layouts.png)

### Visual Settings Editor
![Settings Editor](docs/images/settings.png)

## Installation

### Home Assistant Marketplace (HACS) — Recommended

1. Once available in the Home Assistant Marketplace, open **Settings → Marketplace** (or **HACS**).
2. Search for **Custom Media Card**.
3. Open it, click **Download**, and reload your browser.

### Custom Repository (Fallback)

1. Open **Settings → Marketplace** (or **HACS**) and open the top-right **⋮** menu → **Custom repositories**.
2. Add `https://github.com/codemonkey2k5/HomeAssistent-Custom-Media-Card` with category **Dashboard** (or **Lovelace**).
3. Find **Custom Media Card**, click **Download**, and reload your browser.

### Manual Installation

1. Download `custom-media-card.js` from the latest GitHub release and place it in `/config/www/`.
2. Add `/local/custom-media-card.js` as a **JavaScript Module** under **Settings → Dashboards → Resources**.
3. Reload your browser.

## Configuration

Add the card through the visual dashboard editor (**Add Card → Custom Media Card**). No speaker setup is required — the card automatically discovers your available media players.

```yaml
type: custom:custom-media-card
layout: auto
show_artwork: true
show_seek: true
show_volume: true
```

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `entity` | string | *(auto)* | Optional `media_player` entity used as the starting speaker when set in YAML. Speakers are otherwise discovered automatically and chosen on the card. |
| `layout` | string | `auto` | `auto` (adaptive) or `stacked` (vertical). |
| `title` | string | `MUSIC` | Header title text. |
| `subtitle` | string | *(auto)* | Optional header subtitle override. |
| `show_artwork` | boolean | `true` | Show album artwork (tap to open full-size view). |
| `show_seek` | boolean | `true` | Show seek bar and track timing. |
| `show_volume` | boolean | `true` | Show inline volume slider and mute button. |

## Issues & Feedback

Please open an issue on [GitHub](https://github.com/codemonkey2k5/HomeAssistent-Custom-Media-Card/issues).
