# <picture><source media="(prefers-color-scheme: dark)" srcset=".github/brand/header-dark.svg"><img alt="PageSnap" src=".github/brand/header-light.svg"></picture>

A Chromium screenshot extension that captures whole pages and shares them peer to peer, never uploaded.

Most screenshot tools stop at what is on screen, and sharing one means uploading it.
PageSnap captures the full page, an area or a window in Brave, Chrome or Edge, and Share sends it to one person's browser.
Full page uses the browser's debugging permission and shows its "started debugging" bar.
[Limits](#limits) says what it cannot capture or hide.

![PageSnap's share dialog over a captured test page, with a one-time abhijeet34.github.io link and the box for the 4-digit code the recipient reads out](docs/images/share-request.png)

- **The whole page in one image**, fixed header shown once.
- **Redact and mark up** before sharing: redactions erase pixels.
- **Full resolution**, PNG, JPG or PDF, up to the browser's 32,767-pixel height limit.
- **Nothing is uploaded**: an encrypted browser-to-browser link; peer-finding servers see both IP addresses, the time and roughly the size.
- **A code to catch an impostor**: nothing is sent until you type your recipient's 4 digits.
- **No dependencies, no build step**: plain JavaScript.

## Install

Clone it, then load the folder as an unpacked extension; nothing outside the browser changes.

```sh
git clone https://github.com/Abhijeet34/pagesnap.git
```

1. Open `brave://extensions` (or `chrome://extensions`, `edge://extensions`) and turn on Developer mode.
1. Click "Load unpacked" and choose the `pagesnap` folder.
1. Pin PageSnap to the toolbar.

To remove it, click Remove on its card on the same page.

## Usage

Click the toolbar icon, or press a shortcut:

| Option | Shortcut | What you get |
| --- | --- | --- |
| Full page | `Alt+Shift+F` | The whole page, including what is below the fold. |
| Visible area | `Alt+Shift+V` | What is on screen. |
| Select area | `Alt+Shift+A` | Drag a rectangle; `Esc` cancels. |
| Window or screen | none | Any window or screen, from the system picker. |

Change the shortcuts at `brave://extensions/shortcuts`; a fifth, a full-page capture by scrolling, has none until you set one.

The popup and the toolbar badge show progress while a capture runs.
Each capture opens in a viewer: Fit or 100% (one image pixel per screen pixel), Edit (crop, redact, highlight, arrow, box, draw, text), Copy (`⌘C` or `Ctrl+C`), and Download as PNG (`⌘S` or `Ctrl+S`), JPG or PDF.
Shots stay in the browser's own storage and are deleted after 24 hours, or when there are more than 20; in a private window they go when it closes.

Files are named by time, site and kind, such as `pagesnap_2026-12-14_05-22-15_github.com_full-page.png`, so a folder of them sorts by date.

Share makes a one-time link to send to one person, such as `https://abhijeet34.github.io/pagesnap/#<43 characters>`.
When they open it, ask for the code on their screen and type it in; a wrong code sends nothing.
Keep the viewer tab open until the image arrives.
The code is mixed from both ends of the connection, so if someone else got hold of the link and sits between you, the one your recipient reads out does not work.

### Watch every mode work first

The end-to-end test loads the extension into a throwaway headless Brave profile, checks the captured pixels, and runs a full share between two tabs; it needs Node.js and Brave, or another Chromium passed as `node test/e2e.mjs /path/to/browser`:

```sh
cd pagesnap && npm test
```

It prints one `ok` line per check at each of two screen pixel ratios, how long captures took, and ends each pass with `all passed`; it took 3 minutes 57 seconds on a Mac.
The first lines:

```text
ok   full: height covers the whole page  (1970x12000)
ok   full: fixed header at the top  (#ff0000)
ok   full: every band at its offset  (#1e88e5 #43a047 #fdd835 #8e24aa #00acc1 #f4511e #6d4c41 #3949ab #c0ca33 #d81b60 #00897b #5e35b1)
```

## Limits

- Chromium browsers 128 or newer only; not Firefox or Safari.
- Browser pages (`brave://`, `chrome://`) allow Visible area and Window or screen only.
- Full page shows the browser's "started debugging this browser" bar for a moment; the scrolling capture avoids it.
- Pages taller than 32,767 pixels are scaled down to fit the browser's limit, and the viewer says so.
- Sharing hides the image, not the connection: the public peer-finding servers that introduce the two browsers see both IP addresses, the time and roughly the size.
- A small share of networks block direct connections; there is no relay, so those shares fail and the recipient's page says so.
- Window or screen on macOS needs the browser allowed under Screen Recording in System Settings.

## Documentation

- [What each capture mode does, and every case where capture falls short](docs/explanation/capture.md)
- [What a share link guarantees, what it cannot hide, and the page the recipient opens](docs/explanation/sharing.md)
- [Run the headless, headed and live-share tests before sending a change](docs/how-to/develop.md)

## Contributing, security and support

[CONTRIBUTING.md](CONTRIBUTING.md) says how a change is proposed, and [AGENTS.md](AGENTS.md) holds the build and test rules a change is held to.
[SECURITY.md](SECURITY.md) gives the private route for reporting a vulnerability; never open a public issue for one.
[SUPPORT.md](SUPPORT.md) says where a bug report, a feature request or a question goes, and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) applies in every project space.

## Licence

MIT; see [LICENSE](LICENSE).
Every icon is from [Lucide](https://lucide.dev) 0.460.0, ISC licence (`icons/LUCIDE-LICENSE`).
The typeface is Archivo, SIL Open Font License 1.1 (`share/fonts/OFL.txt`).
