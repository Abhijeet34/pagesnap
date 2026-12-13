# PageSnap

Chromium screenshot extension: full page, visible, area and window capture, with peer-to-peer share links

For anyone on Brave, Chrome or Edge who wants a whole page, an area or a window as a full-resolution PNG or JPG, and a way to hand it to one person without uploading it anywhere.
No dependencies, no build step, and nothing leaves the browser unless you press Share.

## Install

```sh
git clone https://github.com/Abhijeet34/pagesnap.git
```

1. Open `brave://extensions` (or `chrome://extensions`) and turn on Developer mode.
2. Click "Load unpacked" and choose this folder.
3. Pin PageSnap to the toolbar. Change shortcuts at `brave://extensions/shortcuts`.

## Usage

| Option | Shortcut | What you get |
| --- | --- | --- |
| Full page | `Alt+Shift+F` | The whole page, including what is below the fold. |
| Visible area | `Alt+Shift+V` | What is on screen. |
| Select area | `Alt+Shift+A` | Drag a rectangle; `Esc` cancels. |
| Window or screen | none | Any window or screen, from the system picker. |

The popup and the toolbar badge show progress while a capture runs.
Each capture opens in a viewer: Fit or 100% (one image pixel per screen pixel), Copy (`⌘C`), Download as PNG (`⌘S`) or JPG, both at full resolution, and Share.
Shots stay in the browser's local storage and are deleted after 24 hours or once there are more than 20.

Share makes a one-time link, like `https://<receiver page>/#<22 characters>`.
The image goes straight from your open viewer tab to the person who opens it, over an encrypted WebRTC connection; nothing is uploaded or stored anywhere.

To watch every mode work before you rely on it, the end-to-end test loads the extension into a throwaway headless Brave profile and checks the captured pixels and a full share between two tabs:

```sh
npm test
```

It prints one `ok` line per check, 64 at each of two pixel ratios, and ends each pass with `all passed`; it took 3 minutes 43 seconds on this branch.
The first lines:

```text
ok   full: height covers the whole page  (1970x12000)
ok   full: fixed header at the top  (#ff0000)
ok   full: every band at its offset  (#1e88e5 #43a047 #fdd835 #8e24aa #00acc1 #f4511e #6d4c41 #3949ab #c0ca33 #d81b60 #00897b #5e35b1)
```

## Documentation

- [How capture works](docs/explanation/capture.md): what each capture mode does, and the known limits, from the debugging bar to pages taller than 32767 px.
- [How sharing works](docs/explanation/sharing.md): what a share link guarantees, what the trackers can still see, and the receiver page.
- [Test PageSnap](docs/how-to/develop.md): the headless, headed, live-tracker and published-receiver test runs.

## Contributing, security and support

[CONTRIBUTING.md](CONTRIBUTING.md) says how a change is proposed, [SECURITY.md](SECURITY.md) how to report a vulnerability privately, and [SUPPORT.md](SUPPORT.md) where each kind of question goes.
[AGENTS.md](AGENTS.md) holds the build, test and rules a change is held to.

## Licence

MIT.
See [LICENSE](LICENSE).
Interface icons are from [Lucide](https://lucide.dev) 0.460.0, ISC licence (`icons/LUCIDE-LICENSE`).
