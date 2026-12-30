# Darkgift

Dark mode for websites. A Chromium extension modeled on Safari's Adaptive Dark Mode.

- Turns light websites dark and keeps text readable.
- Does not invert photos.
- Stays out of the way on sites that are already dark or have their own dark mode.
- Can be turned off for a single site.

No tracking, no servers, no dependencies.

## Install

Needs a Chromium browser, version 131 or later. Both files are in the
[latest release](https://github.com/zoltrons/darkgift/releases/latest).

**Helium:**

1. Open `helium://flags/#extension-mime-request-handling`, choose **Always prompt for install** and restart Helium.
2. Click the `.crx` file in the release and confirm. Darkgift updates itself from then on.

**Chrome:** only accepts packages from its own store. Unpack the `.zip`, open `chrome://extensions`, turn on
**Developer mode**, click **Load unpacked** and select the folder. Updates are manual.

## How it works

Darkgift does not repaint pages element by element. It gives each stylesheet a dark copy with the same rules and new
colors, and the browser does the rest. That keeps large pages fast.

## Build

Run `bun test` for the unit tests. For the browser tests, install `playwright-core` in your test environment
and run `CHROMIUM_PATH=/path/to/Helium bun test/lifecycle.mjs`. Releases run both suites from the committed files.

`sh tools/pack.sh` creates a clean copy in `dist/`. `sh tools/release.sh` signs and publishes a version.
