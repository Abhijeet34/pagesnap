# Test PageCensor

This guide answers which test run to use before a change and what each one covers; [`AGENTS.md`](../../AGENTS.md) holds the rules a change is held to.

## Before you start

The tests need Node and Brave at its default macOS path, or another Chromium passed as `node test/e2e.mjs /path/to/browser` or in `BROWSER`.
The headed run's Window or screen capture needs Screen Recording allowed for Brave on macOS.

## Steps

```sh
npm test                      # headless Brave, every group at 2x and 1.5x pixel ratios
npm test -- edit share        # only those groups
PAGESNAP_DPR=2 npm test -- edit   # one group at one ratio, about half a minute
PAGESNAP_JOBS=2 npm test      # at most two browsers at once, on a small or busy machine
npm run test:headed           # a visible window; also covers Window or screen
npm run test:wide             # as a wide-gamut display, where colours need converting
PAGESNAP_LIVE=1 node test/e2e.mjs   # Share through the real public servers
npm run test:published        # Share to the published receiver with shipped settings
node test/e2e.mjs /path/to/chrome
PAGESNAP_SHOTS=/tmp/shots npm test   # also saves the popup and viewer as PNGs
```

The groups are `pages` and `layouts` (what a capture holds), `edit` (the viewer, mark-up and exports), `share`, and `modes` (the other capture modes, the popup, failures and expiry).
By default one browser runs for every two processor cores.
The two live runs wait up to 20 seconds for a connection, so they can time out on a network that blocks most of the servers.

The test loads a temporary copy of the extension, with only its server and receiver addresses pointed at this machine, into a throwaway profile, opens the real popup, and checks the captured pixels, progress, downloads, and a full share between two tabs through a local tracker and a local relay.
The headed run answers the window picker with a flag that selects the test's own window by title, so nothing else on screen is captured; on macOS it needs Screen Recording allowed for Brave.

## Check it worked

`npm test` prints each group's `ok` lines once that group is done, and ends with `every group passed`.
A failed check prints `FAIL` and its name, the last line names the groups that failed, and the run exits 1.
