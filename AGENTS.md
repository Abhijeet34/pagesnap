# pagesnap

PageCensor is a Manifest V3 extension for Chromium browsers: `manifest.json` declares it, `src/` holds all of its code as plain JavaScript, HTML and CSS, and nothing is compiled or bundled.
The product is PageCensor wherever a user reads it; `pagesnap` stays as the repository, its Pages address, the database in `src/store.js` and the share protocol's labels in `share/p2p.js`, because changing those breaks links, stored shots or shares between versions.
`share/` is the receiver page a share link opens; `.github/workflows/pages.yml` publishes only that folder to GitHub Pages, and `RECEIVER_URL` in `src/config.js` points at it.
`docs/explanation/capture.md` owns what each capture mode does and its known limits, and `docs/explanation/sharing.md` the share link's guarantees; read those before changing capture or sharing.

## Build

There is no build step: load the folder unpacked as the README's "Install" says.
The toolbar icons are the one generated asset: after editing `icons/icon.svg` or `icons/icon-small.svg`, run `node scripts/icons.mjs` to render the PNG sizes `manifest.json` lists, through headless Brave.

## Test

```sh
npm test
```

`test/run.mjs` runs the groups of `test/e2e.mjs` side by side at pixel ratios 2 and 1.5, each in a throwaway headless Brave profile, and took 98 to 120 seconds on 2026-12-15.
While working, run only the group you are changing, at one ratio: `PAGESNAP_DPR=2 npm test -- edit`; the groups are `pages`, `layouts`, `edit`, `share` and `modes`.
A new top-level block in `test/e2e.mjs` starts with `if (want('<group>'))`; the runner reads the group names from there.
It needs Brave at its default macOS path, or another Chromium passed as `node test/e2e.mjs /path/to/browser` or in `BROWSER`.
A sandbox that stops the browser from starting fails it with `timed out waiting for browser start`, which is not a test failure.
The headed, live-server and published-receiver runs are listed in `docs/how-to/develop.md`.

## Rules a change is held to

- No dependencies and no build step: `package.json` carries scripts only, and the README promises both.
- `share/` stays a static page with no third-party code, a strict content security policy and no referrer, because recipients run whatever that page serves.
- The tracker and relays are named in `share/p2p.js`, `share/index.html` and `manifest.json`; change all three together, or the test refuses to start.
- Workflow actions stay pinned to full commits, as `pages.yml` does, so a moved tag cannot change what is published.
- `LICENSE` is MIT with the holder line `Copyright (c) 2026 Abhijeet`; never edit it.
- Colours, sizes and type come from `share/tokens.css`, the product's own set: solid black bars, a mid grey ground, no decorative outlines, the system typeface. Never add a value outside it; icons are Lucide's, used as drawn, and only where words do not fit.
- Every way an image leaves the viewer goes through `current()` from `src/markup.js`, and the picture on show is that same file once editing ends, so no copy can miss a redaction.
- A redaction writes every pixel it covers solid, whatever its opacity (`tile` in `src/marks.js`), in a fixed pattern; never blur, never make its own pixels coarse, and never let what is under it through.
- The Lucide icons keep their ISC licence in `icons/LUCIDE-LICENSE`.
