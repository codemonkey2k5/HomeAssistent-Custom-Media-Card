# Custom Media Card

A dark media player card for Home Assistant. It fits itself to whatever space you give it and finds your speakers on its own. If you use Music Assistant, you can browse your music in a full-size view without building a separate dashboard for it.

![Wide layout](docs/images/layout-wide.png)

## Features

Tap the album artwork, or use the Browse or Queue button, to open the full-size view. It shows what's playing, with tabs for browsing, the queue, and speakers. Use the Back button or press Escape to close it.

You can search all your Music Assistant providers or just your library. Browse by artist, album, song, playlist, or radio. There are filters for favorites and library items, and several ways to sort the results. Each track has a menu for playing it now or adding it to the queue.

The queue shows what's playing and what's up next, and you can clear it from there. Next to it you'll see the audio quality and source of the current track. If your player supports favorites, there's a heart button too.

The card finds every available speaker without any setup. In the full-size view, speakers are grouped by Home Assistant area. You can change each speaker's volume and add speakers to a group or remove them. Unavailable speakers are listed in a section you can expand.

The layout changes to suit the space on your dashboard, from a wide card to a single row. If the card is too small to show all your speakers, it hides that list. You can still open the full-size view from the artwork.

The card also works without Music Assistant, using the normal Home Assistant media controls and browser. Everything goes through Home Assistant's standard actions.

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
| `entity` | string | *(auto)* | Speaker to start with. Optional, since you can pick one on the card. |
| `layout` | string | `auto` | `auto` fits the space, `stacked` is always vertical. |
| `title` | string | `MUSIC` | Title at the top of the card. |
| `subtitle` | string | *(auto)* | Replaces the text next to the title. |
| `show_artwork` | boolean | `true` | Show album artwork. When it's off, tap the song title to open the full-size view. |
| `show_seek` | boolean | `true` | Show the seek bar and times. |
| `show_volume` | boolean | `true` | Show the volume slider and mute button. |

## Feedback

To report a problem or suggest a change, open an issue on [GitHub](https://github.com/codemonkey2k5/HomeAssistent-Custom-Media-Card/issues).
