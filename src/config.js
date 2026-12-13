// Where recipients open share links: share/, published as this repository's
// GitHub Pages site by .github/workflows/pages.yml. It is a constant, not a
// stored setting: a content script can write extension storage, and whoever
// sets this address runs the page that receives the key. To self-host, change
// it here, and the trackers in share/p2p.js.
export const RECEIVER_URL = 'https://abhijeet34.github.io/pagesnap/';
