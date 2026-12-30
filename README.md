# Custom Media Card

Custom Media Card is a dark Home Assistant media player. It resizes to fit your dashboard and finds your speakers automatically. It also has its own full-size view for Music Assistant, so you don't need a separate dashboard for browsing music.

![Wide layout](docs/images/layout-wide.png)

## Features

Tap the album artwork, or use the Browse or Queue button, to open the full-size view. It shows what's playing, with tabs for browsing, the queue, and speakers. Use the Back button or press Escape to close it.

You can search all your Music Assistant providers or just your library. Browse by artist, album, song, playlist, or radio. There are filters for favorites and library items, and several ways to sort the results. Each track has a menu for playing it now or adding it to the queue.

The queue loads in pages using `music_assistant.get_queue` with `limit` and `offset`. It marks the current and upcoming tracks, and you can clear it from there. You can also see the audio quality and source of the current track. If your player has a favorite button entity, the card shows a button for favoriting the track.

The card finds every available speaker without any setup. In the full-size view, speakers are grouped by Home Assistant area. You can change each speaker's volume and add speakers to a group or remove them. Unavailable speakers are listed in a section you can expand.

The layout changes to suit the space on your dashboard, from a wide card to a single row. If the card is too small to show all your speakers, it hides that list. You can still open the full-size view from the artwork.

You can use the card without Music Assistant. It only uses the standard Home Assistant and `music_assistant` actions, with no direct ingress connection. Without Music Assistant, it uses the standard `media_player` controls and `media_player/browse_media`.

## Screenshots

### Browse and speakers
![Full-size browse view](docs/images/fullsize-browse.png)

### Queue
![Full-size queue view](docs/images/fullsize-queue.png)

### Different card sizes
![Responsive layouts](docs/images/responsive-layouts.png)

### Settings
![Settings editor](docs/images/settings.png)

## Installation

### Home Assistant Marketplace (recommended)

1. Open Settings and choose Marketplace (also called HACS).
2. Search for Custom Media Card and open it.
3. Click Download, then reload your browser.

### Custom repository

If you prefer to add the repository yourself:

1. Open Settings and go to Marketplace, or open HACS.
2. Open the three-dot menu in the top right and choose Custom repositories.
3. Add `https://github.com/codemonkey2k5/HomeAssistent-Custom-Media-Card` and set the category to Dashboard or Lovelace.
4. Find Custom Media Card, click Download, and reload your browser.

### Manual installation

1. Download `custom-media-card.js` from the latest GitHub release and put it in `/config/www/`.
2. Open Settings, then Dashboards, then Resources. Add `/local/custom-media-card.js` as a JavaScript Module.
3. Reload your browser.

## Configuration

Edit your dashboard, choose Add Card, and select Custom Media Card. You don't need to set up speakers because the card finds your media players automatically.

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

## Feedback

To report a problem or suggest a change, open an issue on [GitHub](https://github.com/codemonkey2k5/HomeAssistent-Custom-Media-Card/issues).
