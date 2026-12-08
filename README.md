# Mangaera Max-Fit Reading Mode

Chromium Manifest V3 extension that enters a distraction-free, edge-to-edge reading mode on `https://hentaiera.com/view/*`.

## Features

- Scales comic pages to fit the viewport width or height without clipping.
- Centers the active page on a `#000000` background and hides surrounding page chrome.
- Automatically translates comic pages in-page with a blurred-hull text overlay, skipping comics after two consecutive empty pages.
- Recalculates fit on window resize, fullscreen changes, and live page navigation.
- Press `Esc` to exit reading mode and restore the original page layout.

## Installation

### From Releases

1. Download `mangaera-reading-mode-v1.0.0.zip` from [Releases](https://github.com/y9felix/mangaera-reading-mode/releases).
2. Unpack the archive to a local directory.
3. Open `chrome://extensions` in Chrome or any Chromium browser.
4. Enable **Developer mode**.
5. Click **Load unpacked** and select the unpacked directory.

### From source

```bash
git clone https://github.com/y9felix/mangaera-reading-mode.git
```

Load the cloned directory as an unpacked extension in `chrome://extensions`.

## Structure

- `manifest.json`: Extension manifest (MV3) targeting `https://hentaiera.com/view/*`.
- `background.js`: Service worker handling image downscaling, Lens translation requests, and per-comic session state.
- `lens-proto.js`: Minimal protobuf encoder and decoder for Lens translation requests and responses.
- `translation-renderer.js`: Paragraph clustering, hull blurring, and canvas text overlay renderer.
- `content.js`: DOM observer, viewport scaling, translation overlay lifecycle, and `Esc` exit handler.
- `reading-mode.css`: Fullscreen stage layout, translation overlay positioning, and visibility rules.
- `icons/`: 16px, 48px, and 128px PNG extension icons.

## License

[MIT](LICENSE)
