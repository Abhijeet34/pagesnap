# <picture><source media="(prefers-color-scheme: dark)" srcset=".github/brand/header-dark.svg"><img alt="PageSnap" src=".github/brand/header-light.svg"></picture>

A Chromium screenshot extension that captures whole pages and shares them peer to peer, never uploaded.

A screenshot often holds something its recipient should not see, and sharing usually means uploading it.
PageCensor, the extension here, captures the full page, an area or a window in Brave, Chrome or Edge, erases what you redact from every copy, and uploads nothing.
Share sends it to one person's browser.
[Limits](#limits) says what it cannot capture or hide.

![PageCensor's share dialog over a captured page of sample invoices, with a one-time link and the 4-digit code the recipient read out](docs/images/share-request.png)

- **Redactions erase pixels**, never blur them, in every copy, download and share.
- **The whole page in one image**, fixed header shown once.
- **Full resolution**, PNG, JPG or PDF, up to the browser's 32,767-pixel height limit.
- **Nothing is uploaded**: an encrypted browser-to-browser link; peer-finding servers see both IP addresses, the time and roughly the size.
- **A code to catch an impostor**: nothing is sent until you type your recipient's 4 digits.
- **No dependencies, no build step**.

## Install

Clone it, then load the folder as an unpacked extension; nothing outside the browser changes.

```sh
git clone https://github.com/Abhijeet34/pagesnap.git
```

1. Open `brave://extensions` (or `chrome://extensions`, `edge://extensions`) and turn on Developer mode.
1. Click "Load unpacked" and choose the `pagesnap` folder.
1. Pin PageCensor to the toolbar.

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
Each capture opens in a viewer: Edit (crop, redact, highlight, arrow, box, draw, text, numbered steps), Copy (`⌘C` or `Ctrl+C`), and Download as PNG (`⌘S` or `Ctrl+S`), JPG or PDF.
In a window narrower than the capture it also offers Fit or 100% (one image pixel per screen pixel).
Shots stay in the browser's own storage and are deleted after 24 hours, or when there are more than 20; in a private window they go when it closes.

Files are named by time, site and kind, such as `pagecensor_2026-12-14_05-22-15_github.com_full-page.png`, so a folder of them sorts by date.

Share makes a one-time link to send to one person, such as `https://abhijeet34.github.io/pagesnap/#<43 characters>`.
When they open it, ask for the code on their screen and type it in; a wrong code sends nothing.
Keep the viewer tab open until the image arrives.
The code is mixed from both ends of the connection, so if someone else got hold of the link and sits between you, the one your recipient reads out does not work.

### Watch every mode work first

The end-to-end test loads the extension into a throwaway headless Brave profile, checks the captured pixels, and runs a full share between two tabs; it needs Node.js and Brave, or another Chromium passed as `node test/e2e.mjs /path/to/browser`:

```sh
cd pagesnap && npm test
```

It runs in groups, several at once, at each of two screen pixel ratios.
Each group prints one `ok` line per check and how long captures took; three runs took 98 to 120 seconds on an 8-core Mac.
From the `pages` group, and the last line:

```text
ok   full: height covers the whole page  (1970x12000)
ok   full: fixed header at the top  (#ff0000)
every group passed in 98 s
```

## Limits

- Chromium browsers 128 or newer only; not Firefox or Safari.
- Browser pages (`brave://`, `chrome://`) allow Visible area and Window or screen only.
- Full page shows the browser's "started debugging this browser" bar for a moment; the scrolling capture avoids it.
- Pages taller than 32,767 pixels are scaled down to fit the browser's limit, and the viewer says so.
- Sharing hides the image, not the connection: the public peer-finding servers that introduce the two browsers see both IP addresses, the time and roughly the size.
- A small share of networks block direct connections; there is no relay, so those shares fail and both of you are told.
- Ad blockers and DNS filters can block the peer-finding servers; one of the four reached by both browsers is enough.
- Window or screen on macOS needs the browser allowed under Screen Recording in System Settings.

## Documentation

- [What each capture mode does, and every case where capture falls short](docs/explanation/capture.md)
- [What a share link guarantees, what it cannot hide, and the page the recipient opens](docs/explanation/sharing.md)
- [What PageCensor stores, sends and never collects](docs/explanation/privacy.md)
- [Publish it on the Chrome Web Store](docs/how-to/publish.md)
- [Run the headless, headed and live-share tests before sending a change](docs/how-to/develop.md)

## Contributing, security and support

[CONTRIBUTING.md](CONTRIBUTING.md) says how a change is proposed, and [AGENTS.md](AGENTS.md) holds the build and test rules a change is held to.
[SECURITY.md](SECURITY.md) gives the private route for reporting a vulnerability; never open a public issue for one.
[SUPPORT.md](SUPPORT.md) says where a bug report, a feature request or a question goes, and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) applies in every project space.

## Licence

MIT; see [LICENSE](LICENSE).
Every icon is from [Lucide](https://lucide.dev) 0.460.0, ISC licence (`icons/LUCIDE-LICENSE`).
The typeface is Archivo, SIL Open Font License 1.1 (`share/fonts/OFL.txt`).
