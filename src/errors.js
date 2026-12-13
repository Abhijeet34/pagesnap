// The browser's own refusals name internals ("Cannot access a chrome:// URL");
// this says what they mean and what to do.
export function explain(e) {
  const message = e?.message || String(e);
  // Opening PageSnap grants Visible area on any page, these included.
  if (/^Cannot access an? |cannot be scripted/i.test(message)) return 'The browser keeps extensions out of this page. Visible area still works here.';
  // The grant ends when the tab moves to another site, and never covers files.
  if (/^Cannot access contents/i.test(message)) return 'PageSnap has no access to this page. If it moved to another site, capture it again; for a local file, turn on "Allow access to file URLs" in PageSnap\'s details.';
  return message;
}
