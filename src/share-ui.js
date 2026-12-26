import { newSecret, share } from '../share/p2p.js';
import { RECEIVER_URL } from './config.js';

const EXPIRES_MS = 10 * 60 * 1000;

// `current` gives the image to send, marks painted in; `say` tells the sender
// what happened once the dialog is gone.
export function setupShare(current, say) {
  const button = document.querySelector('.share');
  button.hidden = false;

  const sheet = document.querySelector('.sheet');
  const linkField = sheet.querySelector('.link');
  const copyLink = sheet.querySelector('.copy-link');
  const status = sheet.querySelector('.share-status');
  const statusText = status.querySelector('.text');
  const timer = sheet.querySelector('.timer');
  const request = sheet.querySelector('.request');
  const code = sheet.querySelector('.code');
  const codeHint = sheet.querySelector('.code-hint');
  const bar = sheet.querySelector('.bar.sending');
  const fill = bar.querySelector('.fill');
  const sent = sheet.querySelector('.sent');
  const stopButton = sheet.querySelector('.stop');

  const title = document.title;
  let session = null;
  let countdown = null;
  let pending = null;
  // Bumped whenever the dialog ends a share, so a share still starting when
  // that happens stops itself instead of running behind a closed dialog.
  let attempt = 0;
  let starting = false;

  const setStatus = (text, { live = false, error = false } = {}) => {
    statusText.textContent = text;
    status.classList.toggle('live', live);
    status.classList.toggle('error', error);
  };

  // A dead link is taken away, or it would still be copied and sent.
  function retire(why) {
    linkField.value = '';
    linkField.placeholder = why;
    copyLink.disabled = true;
    stopButton.textContent = 'Done';
    stopButton.classList.add('finish');
  }

  // Listened for only while a share runs, so no other reload or close waits on it.
  const ask = (e) => e.preventDefault();

  function end(note) {
    attempt++;
    removeEventListener('beforeunload', ask);
    clearInterval(countdown);
    timer.textContent = '';
    session?.stop();
    session = null;
    pending = null;
    document.title = title;
    request.hidden = true;
    if (note) setStatus(note);
  }

  function onState(s) {
    document.title = title;
    if (s.state === 'waiting') {
      request.hidden = true;
      bar.hidden = true;
      setStatus(s.note || 'Waiting for someone to open the link', { live: true });
    } else if (s.state === 'request') {
      // The sender is usually in another tab, passing the link on.
      document.title = 'Enter the code: PageCensor';
      pending = s;
      code.value = '';
      codeHint.textContent = '';
      request.hidden = false;
      setStatus('Someone opened the link', { live: true });
      code.focus();
    } else if (s.state === 'declined') {
      request.hidden = true;
      setStatus('Declined. Waiting for someone else to open the link', { live: true });
    } else if (s.state === 'sending') {
      // The limit is on finding a recipient; a slow transfer may outlast it.
      clearInterval(countdown);
      timer.textContent = `${Math.round(s.value * 100)}%`;
      request.hidden = true;
      bar.hidden = false;
      fill.style.transform = `scaleX(${s.value})`;
      if (statusText.textContent !== 'Sending') setStatus('Sending', { live: true });
    } else if (s.state === 'failed') {
      end();
      bar.hidden = true;
      retire('Link used');
      setStatus(s.note, { error: true });
    } else if (s.state === 'sent') {
      clearInterval(countdown);
      timer.textContent = '';
      bar.hidden = true;
      sent.hidden = false;
      status.hidden = true;
      sheet.classList.add('over');
      retire('Link used');
      session = null;
      removeEventListener('beforeunload', ask);
    }
  }

  async function start() {
    const secret = newSecret();
    // The secret goes only in the fragment, which never reaches a server.
    linkField.value = `${RECEIVER_URL}#${secret}`;
    copyLink.disabled = false;
    sent.hidden = true;
    sheet.classList.remove('over');
    status.hidden = false;
    stopButton.textContent = 'Stop sharing';
    stopButton.classList.remove('finish');
    setStatus('Connecting…', { live: true });
    const mine = ++attempt;
    starting = true;
    addEventListener('beforeunload', ask);
    let started;
    try {
      started = await share({ blob: await current(), secret, onState: (s) => mine === attempt && onState(s) });
    } catch (e) {
      console.error(e);
      if (mine === attempt) {
        removeEventListener('beforeunload', ask);
        retire('No link');
        setStatus(`Sharing could not start: ${e.message}`, { error: true });
      } else if (sheet.open && !session) {
        // Reopened while this one was starting: that click found it busy.
        queueMicrotask(start);
      }
      return;
    } finally {
      starting = false;
    }
    if (mine !== attempt) {
      started.stop();
      // Reopened while this one was starting: that click found it busy.
      if (sheet.open && !session) start();
      return;
    }
    session = started;
    const until = Date.now() + EXPIRES_MS;
    const tick = () => {
      const left = Math.max(0, until - Date.now());
      timer.textContent = `${Math.floor(left / 60000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`;
      if (!left && session) {
        end('The link expired. Share again for a new one.');
        retire('Link expired');
      }
    };
    tick();
    countdown = setInterval(tick, 1000);
  }

  button.addEventListener('click', () => {
    sheet.showModal();
    if (!session && !starting) start();
  });

  copyLink.addEventListener('click', async () => {
    const label = copyLink.querySelector('span');
    try {
      await navigator.clipboard.writeText(linkField.value);
      label.textContent = 'Copied';
    } catch {
      linkField.select();
      label.textContent = 'Copy failed';
    }
    setTimeout(() => { label.textContent = 'Copy link'; }, 1500);
  });

  request.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!pending || pending.approve(code.value)) return;
    codeHint.textContent = 'That is not the code for this connection. Check it with them; if it is what they see, decline: someone else opened the link.';
    code.select();
  });
  sheet.querySelector('.decline').addEventListener('click', () => pending?.decline());

  // A link already passed on is dead, so that is said.
  const stop = () => {
    const cut = session || starting;
    end();
    if (cut) say('Sharing stopped. The link no longer works.', { error: true });
  };
  // Not left to the close event, which a tab in the background holds back until
  // it is seen again: the share would run on meanwhile.
  stopButton.addEventListener('click', () => {
    stop();
    sheet.close();
  });
  // Esc closes the dialog natively; sharing stops with it. Not when it was
  // opened again before this event came.
  sheet.addEventListener('close', () => { if (!sheet.open) stop(); });
  // Leaving the page ends the share; the recipient sees the link as closed.
  addEventListener('pagehide', () => end());
}
