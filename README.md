# Custom Media Card

A dark-glass media player card for Home Assistant with a live seek bar, circular transport controls (shuffle, previous, play/pause, next, repeat, stop), inline volume slider, multi-speaker switching and grouping, and built-in Browse Media and Queue/Sources drawers.

Works with any standard Home Assistant `media_player` entity, with optional enhanced queue support for Music Assistant players.

## Screenshots

### Wide Layout (Default 3-Column Panel)
![Wide layout](docs/images/layout-wide.png)

### Responsive Layouts (Adapts to the Card's Size)
![Responsive layouts](docs/images/responsive-layouts.png)

### Built-in Browse Media Drawer
![Browse Media drawer](docs/images/browse-overlay.png)

### Built-in Queue & Sources Drawer
![Queue and Sources drawer](docs/images/queue-overlay.png)

### Card Settings
![Card settings editor](docs/images/settings.png)

## Features

- **Dark glass panel design** with glowing cyan accents, album artwork, and live playback status badge (`PLAYING`, `PAUSED`, `IDLE · LAST PLAYED`).
- **Adapts to the card's size**: the card measures its own width and height and switches between the full panel, a compact layout, a one-row strip for short cards, and a narrow vertical layout for tall, slim cards, adding or removing parts as it is resized.
- **Three layout options**: `wide` (3-column panel), `compact` (no speaker sidebar, with a quick speaker-switcher pill), and `stacked` (vertical layout). Each still adapts to the space it gets.
- **Full transport controls**: shuffle, previous, play/pause, next, repeat (`off` / `all` / `one`), stop, browse, and queue/sources. Buttons automatically disable when a player does not advertise that capability.
- **Live seek bar and inline volume slider**: smooth drag interaction, mute toggle, and live elapsed-time tracking while playing.
- **Multi-speaker switching & grouping**: click any speaker in the right-hand list to control it, or tap `+` / `✓` to group and ungroup speakers via Home Assistant's standard `media_player.join` and `media_player.unjoin` services (works across Sonos, Music Assistant, Squeezebox, LinkPlay, HEOS, Bluesound, and other group-capable integrations).
- **Built-in Browse & Queue drawers**:
  - **Browse** uses Home Assistant's standard `media_player/browse_media` API to navigate folders and start playback. Degrades gracefully on players that do not support media browsing.
  - **Queue & Sources** shows the full queue on Music Assistant players when `music_assistant.get_queue` returns the queue items (its `limit` option). Otherwise it shows the current and next track, and on standard media players it shows now-playing details plus a `source_list` input selector.
- **Full GUI editor & card picker preview**: configure every option visually in the dashboard editor with native `media_player` entity pickers, plus a live demo preview in the Add Card picker.

## Breaking Changes (v1.0 → v2.0.0)

Version 2.0.0 is a complete rebuild of the card. If you are upgrading from v1.0 (`New!`), review these changes:

1. **Complete visual & layout redesign**: replaces the fixed 300×370 light-blue album-art box with the responsive dark-glass media panel (`wide`, `compact`, and `stacked` layouts).
2. **Removed hardcoded default entity**: v1.0 defaulted to one fixed example player. In v2.0.0 you must set `entity` (via the GUI editor or YAML) or rely on `auto_discover_players` (on by default) to pick available players.
3. **Removed `scale` option**: fixed pixel scaling (`scale: 1`) has been replaced by responsive container sizing and the `layout` option (`wide`, `compact`, `stacked`). Any leftover `scale` key in existing YAML is safely ignored.
4. **New primary card type (with backwards-compatible alias)**: the primary type is now `custom:custom-media-card`. Existing dashboards using `type: custom:music-assistant-custom-card` continue to work through a built-in alias, so your existing YAML will not break.
5. **New filename and Marketplace/HACS packaging**: replaces the manual `Java Script Code for WWW` / `music-assistant-controls.js` copy-paste install with `custom-media-card.js` and `hacs.json`.

### Migrating from v1.0

1. Remove the old manual `/local/music-assistant-controls.js` resource (if you installed v1.0 manually) and install v2.0.0 via the Marketplace / HACS.
2. Open your card in the dashboard editor (or update YAML):
   - Optional: change `type: custom:music-assistant-custom-card` to `type: custom:custom-media-card` (the old type remains supported as an alias).
   - Remove `scale`.
   - Ensure `entity` is set to your `media_player.*` entity, and optionally add `players` or pick a `layout`.

## Installation

### Home Assistant Marketplace / HACS (Recommended)

Once available in the Marketplace:

1. Open **Settings → Marketplace** (or **HACS → Frontend** on older Home Assistant versions).
2. Search for **Custom Media Card**.
3. Open it and click **Download**.
4. Reload your browser.

### Custom Repository (Fallback)

Until the card is listed in the default Marketplace catalog, you can add it as a custom repository:

1. Open **Settings → Marketplace** (or **HACS**), click the **⋮** menu in the top right, and select **Custom repositories**.
2. Add `https://github.com/codemonkey2k5/HomeAssistent-Custom-Media-Card` with category **Dashboard** (or **Lovelace** / **Plugin**).
3. Search for **Custom Media Card**, click **Download**, and reload your browser.

### Manual Installation

1. Download `custom-media-card.js` from the [latest release](https://github.com/codemonkey2k5/HomeAssistent-Custom-Media-Card/releases).
2. Copy it to `/config/www/custom-media-card.js`.
3. Add a Dashboard Resource at **Settings → Dashboards → ⋮ → Resources**:
   - **URL**: `/local/custom-media-card.js`
   - **Resource type**: `JavaScript Module`
4. Reload your browser.

## Configuration

Add the card through **Add Card → Custom Media Card** to use the visual GUI editor, or configure it in YAML:

### Options

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `entity` | string | **required** | Primary `media_player` entity ID. |
| `players` | list | `[]` | Additional `media_player` entities shown for quick switching and grouping. |
| `layout` | string | `wide` | Panel layout: `wide`, `compact`, or `stacked`. |
| `title` | string | `MUSIC` | Header title next to the accent bar. |
| `subtitle` | string | *(auto)* | Optional header subtitle override. Defaults to the player's app/integration name. |
| `auto_discover_players` | boolean | `true` | Automatically include other available Music Assistant `media_player` entities (or all available media players when the primary player is not a Music Assistant player). |
| `show_artwork` | boolean | `true` | Show the album artwork tile. |
| `show_seek` | boolean | `true` | Show the seek bar and timestamps. |
| `show_volume` | boolean | `true` | Show the inline mute button and volume slider. |
| `show_speakers` | boolean | `true` | Show the speakers & grouping column (`wide` and `stacked` layouts). |
| `max_speakers` | number | `2` | Maximum additional speakers shown in the speakers list (`0`–`12`). |
| `browse_path` | string | `""` | Optional dashboard URL path (e.g. `/lovelace/media`) to navigate to instead of opening the built-in Browse/Queue drawers. |

### YAML Examples

**Basic:**

```yaml
type: custom:custom-media-card
entity: media_player.example_speaker
```

**Wide layout with multi-speaker grouping:**

```yaml
type: custom:custom-media-card
entity: media_player.living_room
players:
  - media_player.kitchen
  - media_player.patio
layout: wide
```

**Compact layout:**

```yaml
type: custom:custom-media-card
entity: media_player.living_room
players:
  - media_player.kitchen
layout: compact
```

**Stacked layout for narrow columns or mobile:**

```yaml
type: custom:custom-media-card
entity: media_player.living_room
players:
  - media_player.kitchen
layout: stacked
```

## Music Assistant & Standard Media Players

- **Standard Home Assistant `media_player`**: works out of the box for playback, seek, shuffle, repeat, stop, volume, mute, speaker switching, grouping (`media_player.join` / `media_player.unjoin`), media browsing (`media_player/browse_media`), and source selection (`source_list`).
- **Music Assistant (optional)**: when the active player is a Music Assistant player and `music_assistant.get_queue` is available, the Queue drawer shows the full queue when that action returns the queue items (supported by recent Home Assistant versions). Otherwise it shows the current and next track. No extra configuration is required.

## License

Licensed under the [GNU General Public License v3.0](LICENSE).
