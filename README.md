# Darkgift

Dark mode for websites. A Chromium extension modeled on Safari's Adaptive Dark Mode.

- Turns light websites dark and keeps text readable.
- Does not invert photos.
- Stays out of the way on sites that are already dark or have their own dark mode.
- Can be turned off for a single site.

No tracking, no servers, no dependencies.

## Install

Works in Chrome, Helium and other Chromium browsers, version 131 or later.

1. Download the zip from the latest release and unpack it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the unpacked folder.

## How it works

Darkgift does not repaint pages element by element. It gives each stylesheet a dark copy with the same rules and new
colors, and the browser does the rest. That keeps large pages fast.

## Build

`sh tools/pack.sh` creates a clean copy in `dist/`.
