# How sharing works

This page answers what a share link guarantees and what it cannot hide; read it before changing sharing.
The extension side is `src/share-ui.js`, and the receiver page is `share/` in this repository.

Share makes a one-time link, like `https://<receiver page>/#<43 characters>`.
The image goes straight from your open viewer tab to the person who opens it, over an encrypted WebRTC connection; nothing is uploaded or stored anywhere.

- The 256-bit key sits after `#`, which browsers never send to a server. The receiver page removes it from the address bar as it loads; the browser's history still records the visit, which is harmless once the link has been used, stopped or expired.
- A public WebTorrent tracker and three public Nostr relays introduce the two browsers. What passes through them is encrypted and authenticated with the key, so none of them can read it or put itself in the middle.
- The image is encrypted with AES-256-GCM under that key as well, on top of WebRTC's DTLS.
- The recipient's screen shows a 4-digit code, mixed from both connection fingerprints and a nonce from each side, with the recipient's committed before the sender's is revealed. You type it in. Someone else holding the link who sits between you therefore passes only by a 1-in-10,000 chance per try, and each try shows you a request.
- Nothing is sent until you type the recipient's code. A forwarded link gets you a request you can decline; several recipients queue and are shown one at a time.
- The link is the credential: someone else holding it could also pose as the sender. The recipient's page keeps the code on screen with the image, so they can check you were the one who asked for it.
- The link works once, for at most 10 minutes until someone's code is accepted, and only while the share dialog is open.

## Why the code is typed, not compared

A "does it match?" button can be pressed without looking.
In a [2017 study of 25 people](https://arxiv.org/html/1707.05285) comparing messenger codes remotely, about 40% of mismatched numeric codes were accepted.
Those codes were longer than 4 digits, so the figure shows the risk rather than measuring it here.
Typing leaves the comparison to PageCensor, and your side never shows the code it expects.

## Quantum computers

Someone could record a transfer today and break WebRTC's key exchange with a quantum computer later.
They would be left with AES-256 ciphertext whose key was only ever in the link, and [NIST does not expect](https://csrc.nist.gov/projects/post-quantum-cryptography/faqs) quantum computers to break AES, even at 128 bits.
That holds only while the link itself stays secret: whoever recorded the transfer and also has the link, from a chat history say, needs no more than to break the key exchange.
The check that no one sits between you rests on the connection's certificates, which an attacker would have to break during the share, not years after.

## The receiver page

The receiver page is `share/` in this repository, a static page with no third-party code, a strict content security policy and no referrer.
Its security policy lets it connect to the four servers named in `share/p2p.js` and nowhere else.
It is published at `https://abhijeet34.github.io/pagesnap/` by `.github/workflows/pages.yml`, which deploys only `share/` whenever a push to `main` changes it.
Whoever controls that repository controls the page recipients run, so the account needs two-factor authentication.

## Known limits

The two browsers try all four servers at once, and any one that both reach is enough.
On 2026-12-16 each of the three relays alone introduced two browsers in 30 of 30 tries, at a median of 1.1 to 1.8 seconds.
Relays are there because DNS filters block many trackers, and the tracker that is left can stall: alone, it failed 2 of 56 tries the day before.
When all four are out of reach, both ends say so.

A relay takes only signed messages, so each share signs its own with a throwaway key.
That signature protects nothing, and the key can be worked out from it; what protects the messages is the key in the link.

What it cannot hide: the tracker, relays and STUN servers see both IP addresses, the time, and roughly how big the transfer is.
A small share of networks block direct connections; with no server to pass the image through, those transfers fail, and both ends say so after about 20 seconds, so you can send the image another way.
