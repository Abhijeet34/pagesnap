# How sharing works

This page answers what a share link guarantees and what it cannot hide; read it before changing sharing.
The extension side is `src/share-ui.js`, and the receiver page is `share/` in this repository.

Share makes a one-time link, like `https://<receiver page>/#<22 characters>`.
The image goes straight from your open viewer tab to the person who opens it, over an encrypted WebRTC connection; nothing is uploaded or stored anywhere.

- The 128-bit key sits after `#`, which browsers never send to a server. The receiver page removes it from the address bar as it loads; the browser's history still records the visit, which is harmless once the link has been used, stopped or expired.
- Public WebTorrent trackers introduce the two browsers. What passes through them is encrypted and authenticated with the key, so a tracker can neither read it nor put itself in the middle.
- The image is encrypted with the key as well, on top of WebRTC's DTLS.
- Both screens show a 4-digit code, mixed from both connection fingerprints and a nonce from each side, with the recipient's committed before the sender's is revealed. Someone else holding the link who sits between you therefore matches both codes only by a 1-in-10,000 guess per try, and each try shows you a request.
- Nothing is sent until you check the code with the recipient and press Send. A forwarded link gets you a request you can decline; several recipients queue and are shown one at a time.
- The link is the credential: someone else holding it could also pose as the sender. The recipient's page keeps the code on screen with the image, so they can check you saw it.
- The link works once, for at most 10 minutes, and only while the share dialog is open.

## The receiver page

The receiver page is `share/` in this repository, a static page with no third-party code, a strict content security policy and no referrer.
It is published at `https://abhijeet34.github.io/pagesnap/` by `.github/workflows/pages.yml`, which deploys only `share/` whenever a push to `main` changes it.
Whoever controls that repository controls the page recipients run, so the account needs two-factor authentication.

## Known limits

What it cannot hide: the trackers and STUN servers see both IP addresses, the time, and roughly how big the transfer is.
A small share of networks block direct connections; without a relay server those transfers fail, and the receiver page says so.
