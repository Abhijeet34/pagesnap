# How capture works

This page answers what each capture mode does and where capture falls short; read it before changing capture.
The service worker `src/background.js` runs every capture, `src/page.js` is injected for scrolling and full-page capture, `src/area.js` draws the area selection, `src/window.js` asks for a window or screen, and `src/store.js` keeps the shots.

## Capture modes

| Option | Shortcut | What you get |
| --- | --- | --- |
| Full page | `Alt+Shift+F` | The whole page. It scrolls through once so lazy images load, then renders the document in one pass (the DevTools "Capture full size screenshot" path). App layouts that scroll an inner pane are stitched from that pane instead. |
| Visible area | `Alt+Shift+V` | What is on screen. |
| Select area | `Alt+Shift+A` | Drag a rectangle; `Esc` cancels. |
| Window or screen | none | Any window or screen, from the system picker. |

A stitched full-page capture that never shows the browser's debugging bar is available as a shortcut you can assign at `brave://extensions/shortcuts`.

## Known limits

- Full page shows the browser's "started debugging this browser" bar for a moment, because it uses the DevTools protocol. If DevTools is already attached to the tab, it falls back to scrolling capture.
- Pages whose real content scrolls inside an inner pane make Full page fall back to Scrolling capture of that pane.
- Scrolling capture hides fixed elements after the first frame and returns sticky ones to their place in the page, so headers appear once. This includes elements inside open shadow roots.
- Switching tabs during a capture stops it with an error rather than mixing two tabs into one image.
- Pages taller than 32767 px, or above 268M pixels, are scaled down to fit Chromium's canvas limit. A page that keeps growing while it is captured (infinite feeds) is cut off at that limit, and the viewer says so.
- Content that lives entirely inside an `<iframe>` is captured only as far as the visible part of the frame.
- Browser pages (`brave://`, `chrome://`, the extension store) cannot be captured.
- Window or screen on macOS needs the browser allowed under System Settings > Privacy & Security > Screen Recording.
