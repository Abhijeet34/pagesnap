# Privacy

This page answers what PageCensor stores, what it sends and to whom; it is also the privacy policy for a store listing.

PageCensor has no account, no analytics and no server of its own.
Its maintainer receives nothing from it.

## What stays in your browser

- Each capture, with the page's title and address, so the viewer can show them and name the file.
- What you draw on a capture.
- Progress and the armed area selection, in memory, until the browser closes.

Captures and drawings are deleted after 24 hours, or sooner when there are more than 20.
In a private window they are gone when it closes.
Removing the extension removes them all.

## What leaves it, and only when you ask

Copy and Download put the image on your clipboard or in your downloads folder.

Share sends the image, encrypted, straight to the one browser whose code you type in.
To introduce the two browsers it contacts one public tracker, three public Nostr relays and two STUN servers, named in `share/p2p.js`.
Each can see the IP address of both people and the time of the share; none can read the image or the link's key.
The recipient's page is on GitHub Pages, so GitHub sees that the page was opened, and not the key.
[How sharing works](sharing.md) has the detail.

## What it can read

PageCensor reads a page only when you start a capture on it, through the toolbar button or a shortcut.
It sells, transfers and uses nothing for advertising, credit or any purpose but taking the screenshot you asked for.

Questions go where [SUPPORT.md](../../SUPPORT.md) says.
