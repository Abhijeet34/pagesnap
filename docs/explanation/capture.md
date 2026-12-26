# How capture works

This page answers what each capture mode does and where capture falls short; read it before changing capture.
The service worker `src/background.js` runs every capture, `src/page.js` is injected for scrolling and full-page capture, `src/area.js` draws the area selection, `src/window.js` asks for a window or screen, and `src/store.js` keeps the shots.

## Capture modes

| Option | Shortcut | What you get |
| --- | --- | --- |
| Full page | `Alt+Shift+F` | The whole page. It scrolls through once so lazy images load, then renders the document in one pass (the DevTools "Capture full size screenshot" path). App layouts that scroll an inner pane are stitched from that pane instead, with frames from the same protocol, which has no limit on captures per second. |
| Visible area | `Alt+Shift+V` | What is on screen. |
| Select area | `Alt+Shift+A` | Drag a rectangle; `Esc` cancels. |
| Window or screen | none | Any window or screen, from the system picker. |

A stitched full-page capture that never shows the browser's debugging bar is available as a shortcut you can assign at `brave://extensions/shortcuts`.

Scrollbars never appear, except in Window or screen captures of anything but the tab PageCensor was opened on.
The window's own is cropped off, and those inside the page turn transparent for the capture but keep their room, so no text moves.
Every image is sRGB, whatever display it came from, so its colours look the same in apps that ignore colour profiles; colours only a wide-gamut display can show are brought into range.
It also records its scale, 144 dpi from a 2x display, so other apps open it at the size it had on screen.
Browser zoom keeps its full resolution: a page at 125% gives 1.25 times the pixels.
In a private window PageCensor runs separately, and its shots live in that window's memory instead of on disk.

## Marking up

Edit draws on the capture: redactions, highlights, arrows, boxes, freehand lines, text and numbered steps, each with its own opacity and, for all but the first two, one of three sizes.
A click with Steps places the next number, and taking one out renumbers the rest.
The colour and size last chosen are remembered in this browser.
A mark just drawn is picked, whatever tool is on: drag it to move it, a corner or an arrow's end to size it, the dot to turn it, and Delete removes it.
A click on another mark picks that one, `.` and `,` step through them, and a double-click on text changes its words.
While Redact or Highlight is on, only a press inside the picked cover moves it, so the next one can start right beside it.
A freehand stroke shows its corners only once clicked, so the next stroke of a word can start on it.
After Done, a click on a mark in the picture opens Edit again with it picked.
A redaction cannot be turned, as a slanted edge would only half cover the pixels along it.
`⌘Z` or `Ctrl+Z` undoes.
`E` opens Edit, and in it one key picks each tool: `V` Select, `C` Crop, `R` Redact, `H` Highlight, `A` Arrow, `B` Box, `D` Draw, `T` Text and `N` Steps.
Without a pointer, Enter places a mark, the arrow keys move it, with Shift they size it, and `[` and `]` turn it; freehand drawing needs a pointer.
On a touchscreen, one finger draws and two scroll.

A redaction replaces every pixel it covers with a mosaic in shades of the page around it, taken only from pixels that stay visible.
It looks pixelated but is a fixed pattern, not the hidden pixels made coarse, so there is nothing in it to recover.
Its shade can be made stronger or fainter, which never changes what is under it: that is gone at every setting.
There is no blur or pixelate option, because [text hidden that way can be recovered](https://petsymposium.org/popets/2016/popets-2016-0047.php).
To tint something that should stay readable, use Highlight.

Crop keeps one part of the capture, and the rest is in no copy, download or share.
It can be changed or removed for as long as the capture is kept.

Marks are in the pixels of every copy, download and share, and, once Done is pressed, of the picture on show.
They are stored beside the capture, so a reload shows the edited picture and the marks can still be changed.
The capture itself stays whole in this browser until both expire, within a day.

## PDF

A PDF is one page the size the picture has on screen, at 96 CSS pixels to the inch, so nothing is cut by a page break.
It holds the same pixels as the PNG, and no author, program or date.
It is a picture: its text cannot be searched or selected.
A PDF page cannot be longer than 200 inches, so a longer capture is scaled down on the page, with every pixel kept.

## A picture, not a recording

Window or screen also saves a still PNG.
Chrome offers extensions a screen only as a video stream, so PageCensor opens one, keeps a single frame and closes it.
That has two costs: colour edges are slightly softer than in the other modes, because video stores colour at lower detail, and on a whole screen the browser's own "sharing your screen" bar is in the picture.
For a web page, Visible area or Full page is always the sharper choice.

## Known limits

- Full page shows the browser's "started debugging this browser" bar for a moment, because it uses the DevTools protocol. If DevTools is already attached to the tab, it falls back to scrolling capture.
- Pages whose real content scrolls inside an inner pane give an image of that pane, without what surrounds it.
- Scrolling capture hides fixed elements after the first frame and returns sticky ones to their place in the page, so headers appear once. This includes elements inside open shadow roots.
- Switching tabs during a capture stops it with an error rather than mixing two tabs into one image.
- Pages taller than 32767 px, or above 268M pixels, are scaled down to fit Chromium's canvas limit. A page that keeps growing while it is captured (infinite feeds) is cut off at that limit, and the viewer says so.
- Content that lives entirely inside an `<iframe>` is captured only as far as the visible part of the frame.
- Browser pages (`brave://`, `chrome://`) allow Visible area and Window or screen only, scrollbars included.
- A page magnified by pinching cannot be captured by scrolling or with Select area, because only the magnified part is on screen; PageCensor asks for the pinch to be undone.
- Images near the end of a page longer than 60 screens may not have loaded in Full page; the viewer says so.
- Window or screen on macOS needs the browser allowed under System Settings > Privacy & Security > Screen Recording.
