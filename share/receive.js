import { fileName } from './name.js';
import { isSecret, receive } from './p2p.js';

const title = document.querySelector('h1');
const status = document.querySelector('.status');
const codeBlock = document.querySelector('.code-block');
const code = document.querySelector('.code');
const covered = document.querySelector('.covered');
const percent = document.querySelector('.percent');
const result = document.querySelector('.result');

const secret = location.hash.slice(1);
// The key leaves the address bar before anything else runs. The browser's
// history keeps the visit as it was opened; what protects that copy is that a
// link stops working once used, stopped or expired.
history.replaceState(null, '', location.pathname + location.search);
// Another link pasted into this tab changes only the part after #, which loads
// nothing by itself.
addEventListener('hashchange', () => { if (location.hash) location.reload(); });

function fail(heading, text) {
  title.textContent = heading;
  status.textContent = text;
  codeBlock.hidden = true;
  percent.textContent = '';
  covered.style.setProperty('--arrived', 0);
}

// The key is gone from the address bar by now, so a reload or a trip back
// through history lands here keyless; say so instead of blaming the link.
const revisited = ['reload', 'back_forward'].includes(performance.getEntriesByType('navigation')[0]?.type);

if (revisited && !secret) {
  fail('This page was reloaded', 'Reloading drops the link’s key. Open the original link again.');
} else if (!isSecret(secret)) {
  fail('This link is incomplete', 'Ask the sender to copy the whole link again.');
} else {
  receive({
    secret,
    onState(s) {
      if (s.state === 'connecting') {
        status.textContent = 'Connecting to the sender…';
      } else if (s.state === 'connected') {
        status.textContent = 'Connected. Waiting for the sender…';
      } else if (s.state === 'approval') {
        code.textContent = s.code;
        codeBlock.hidden = false;
        status.textContent = 'Connected. Waiting for the sender to enter the code.';
      } else if (s.state === 'receiving') {
        codeBlock.hidden = true;
        covered.style.setProperty('--arrived', s.value);
        percent.textContent = `${Math.round(s.value * 100)}%`;
        if (status.textContent !== 'Receiving') status.textContent = 'Receiving';
      } else if (s.state === 'received') {
        const url = URL.createObjectURL(s.blob);
        percent.textContent = '';
        covered.classList.add('open');
        title.textContent = 'Screenshot received';
        status.textContent = `Code ${s.code}. Download it to keep it; closing this tab discards it.`;
        const img = result.querySelector('img');
        // One image pixel per screen pixel, as the sender saw it.
        img.onload = () => { img.style.width = `${img.naturalWidth / devicePixelRatio}px`; };
        img.src = url;
        const link = result.querySelector('.download');
        link.href = url;
        link.download = fileName({ at: Date.now(), kind: 'shared', ext: s.blob.type === 'image/jpeg' ? 'jpg' : 'png' });
        result.hidden = false;
      } else if (s.state === 'declined') {
        fail('The sender declined', 'Nothing was sent. Ask them for a new link if this was a mistake.');
      } else if (s.state === 'unreachable') {
        fail('Couldn’t receive the screenshot', s.note);
      }
    },
  }).catch((e) => fail('Couldn’t receive the screenshot', e.message));
}
