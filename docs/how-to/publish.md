# Publish on the Chrome Web Store

This guide takes a tested `main` to a store submission.
The account, the name and the final click are the maintainer's.

## Before you start

- A Chrome Web Store developer account: a one-time fee, and two-step verification on the Google account.
- The name, PageCensor, still free: search it in the store and in the [United States trademark register](https://tmsearch.uspto.gov/).
  Both had no match on 2026-12-15; at least five store listings use the earlier name, PageSnap.
  No other country's register has been searched.
- A higher `version` in `manifest.json` than the last upload.

## Steps

1. Run `npm test`, then build the package from the commit, which leaves out tests and documents:

   ```sh
   git archive --format=zip -o ~/Downloads/pagecensor.zip HEAD manifest.json LICENSE src share icons
   ```

1. Upload it in the [developer dashboard](https://chrome.google.com/webstore/devconsole), with `docs/images/store.png` (1280x800) as the screenshot.
1. Give the published address of [the privacy page](../explanation/privacy.md) as the privacy policy.
1. Fill the Privacy tab from the next two sections, and answer "No" to remote code.

## Single purpose

> Takes a screenshot of a page, an area or a window, lets you redact and mark it up, and saves it or sends it to one person.

## Why each permission is needed

| Permission | Reason to give |
| --- | --- |
| `activeTab` | Captures the page you are on, only after you click the button or press a shortcut. |
| `scripting` | Measures and scrolls that page, hides its scrollbars for the capture, and draws the area selection. |
| `debugger` | Renders a long page in one pass at full resolution, as DevTools' own full size screenshot does. Attached only for that capture. |
| `desktopCapture` | Window or screen, through the browser's own picker. |
| `storage` | Holds capture progress and the armed area selection in memory. |
| `alarms` | Deletes captures after 24 hours. |

`debugger` brings the widest install warning and cannot be made optional: [Chrome lists it](https://developer.chrome.com/docs/extensions/reference/api/permissions) among the permissions that must be asked for at install.
Without it, Full page would always be the scrolling capture, which is limited to two frames a second.

## Check it worked

Install the package from the store's test link in a clean profile, take a Full page capture, redact something, and share it to a second browser.
