// One pattern for every file PageCensor saves, on both ends of a share:
//   pagecensor_2026-12-14_05-22-15_github.com_full-page.png
// Local time, largest unit first, so a folder sorted by name is in order.
// "_" separates the parts and "-" the words inside one, and nothing needs
// quoting in a shell or escaping in a URL. The page's title stays out: it has
// no fixed form, and a file name travels further than its owner expects.
export function fileName({ at, site = '', kind, ext }) {
  const d = new Date(at);
  const two = (n) => String(n).padStart(2, '0');
  const date = [d.getFullYear(), two(d.getMonth() + 1), two(d.getDate())].join('-');
  const time = [d.getHours(), d.getMinutes(), d.getSeconds()].map(two).join('-');
  return `${['pagecensor', date, time, site, kind].filter(Boolean).join('_')}.${ext}`;
}

// The page's host, or what stands in for one. Hosts are ASCII already.
export function siteOf(url) {
  let u;
  try { u = new URL(url); } catch { return ''; }
  if (u.protocol === 'file:') return 'local-file';
  return u.host.replace(/^www\./, '').replace(/[^a-z0-9.-]+/gi, '-').replace(/^-|-$/g, '').slice(0, 60);
}
