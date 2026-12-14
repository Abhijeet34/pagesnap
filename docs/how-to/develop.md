# Test PageSnap

This guide answers which test run to use before a change and what each one covers; [`AGENTS.md`](../../AGENTS.md) holds the rules a change is held to.

## Before you start

The tests need Node and Brave at its default macOS path, or another Chromium passed as `node test/e2e.mjs /path/to/browser` or in `BROWSER`.
The headed run's Window or screen capture needs Screen Recording allowed for Brave on macOS.

## Steps

```sh
npm test                      # headless Brave, at 2x and 1.5x pixel ratios
npm run test:headed           # a visible window; also covers Window or screen
npm run test:wide             # as a wide-gamut display, where colours need converting
PAGESNAP_LIVE=1 node test/e2e.mjs   # Share through the real public trackers
npm run test:published        # Share to the published receiver with shipped settings
node test/e2e.mjs /path/to/chrome
PAGESNAP_SHOTS=/tmp/shots npm test   # also saves the popup and viewer as PNGs
```

The test loads a temporary copy of the extension, with only its tracker and receiver addresses pointed at this machine, into a throwaway profile, opens the real popup, and checks the captured pixels, progress, downloads, and a full share between two tabs through a local tracker.
The headed run answers the window picker with a flag that selects the test's own window by title, so nothing else on screen is captured; on macOS it needs Screen Recording allowed for Brave.

## Check it worked

`npm test` prints one `ok` line per check and ends each of its two passes, at pixel ratios 2 and 1.5, with `all passed`; a failed check prints `FAIL` and its name, and the run exits 1.
