// Undoes what a failure left on the toolbar.
export function clearError() {
  chrome.action.setBadgeText({ text: '' });
  chrome.action.setTitle({ title: 'PageCensor' });
}

// The browser's own refusals name internals ("Cannot access a chrome:// URL");
// this says what they mean and what to do.
export function explain(e) {
  const message = e?.message || String(e);
  // Opening PageCensor grants Visible area on any page, these included.
  if (/^Cannot access an? |cannot be scripted/i.test(message)) return 'The browser keeps extensions out of this page. Visible area still works here.';
  // The grant ends when the tab moves to another site, and never covers files.
  if (/^Cannot access contents/i.test(message)) return 'PageCensor has no access to this page. If it moved to another site, capture it again; for a local file, turn on "Allow access to file URLs" in PageCensor\'s details.';
  return message;
}
