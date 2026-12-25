# Industrial Precision Workstation

The interface prioritizes the drawing and camera image over decoration. It
uses flat surfaces, restrained borders, and Japanese-capable system fonts with
IBM Plex Sans for Latin text and numbers. Light is the default theme; a dark
theme is available from the header switch.

See the [Japanese screen-by-screen guide](user_guide/AI自動投影_かんたん操作ガイド.html) and the [simplified pane map](user_guide/assets/画面構成.svg). Guide images use synthetic parts, never factory captures.

## Tokens

| Purpose | Light | Dark |
| --- | --- | --- |
| Primary / hover / soft | `#315F78` / `#23485D` / `#EAF2F6` | `#3A7290` / `#417B99` / `#223845` |
| Primary-tinted text | `#23485D` | `#8FC3DE` |
| Background / surface / secondary surface | `#F2F5F7` / `#FFFFFF` / `#F6F8FA` | `#12181C` / `#1B2329` / `#232D34` |
| Text / secondary / divider / control border | `#20313C` / `#516572` / `#D1DCE2` / `#788B96` | `#E4EBEF` / `#A3B3BD` / `#33414A` / `#6B7F8B` |
| Selection / selection background | `#2563EB` / `#EFF6FF` | `#6EA8FF` / `#1C2F4D` |
| Success / warning / danger | `#18794E` / `#A45A00` / `#B42318` | `#4CC38A` / `#F0B259` / `#FF8A7A` |
| Unsaved badge background / text | `#FFF1D9` / `#784300` | `#4A3410` / `#FFD595` |
| Camera / PDF surroundings | `#202528` / `#E6E9EB` | `#0B0F12` / `#0F1418` |

All tokens are CSS custom properties in `frontend/src/styles.css`: light values
on `:root`, dark overrides on `:root[data-theme="dark"]`. New UI must use the
tokens instead of literal colors so both themes stay complete.

These are UI colors only. Saved contour colors and line styles are independent
of the theme and must never be replaced by theme defaults. The PDF page keeps
its own colors (white paper) in both themes, prompt markers on the camera image
use fixed colors, and the company wordmark stays on a white ground.

The theme is a per-browser display preference (`hkai-theme` in localStorage,
applied as `data-theme` on `<html>`; a small inline script in `index.html`
applies a stored dark theme before first paint). It is not project data, does
not mark the project as unsaved, and does not affect `result.pdf`.

## Layout and controls

Use 4, 8, 12, 16, 24 and 32 px spacing; 14 px body text, 12–13 px
secondary text, 17 px panel titles, and a 19 px application title. Controls
have a common minimum height and clear primary, secondary, destructive,
disabled and focus states. Use compact, flat sections rather than nested cards.

The desktop workspace has resizable camera, drawing and inspector panes.
The drawing takes the remaining space. At 1400 px and below, the inspector
opens as a dismissible drawer over the two primary panes; controls remain
available. Widths are clamped to the viewport, saved locally, keyboard
adjustable, and resettable. Individual panels scroll rather than the whole
application.

The header pairs the unmodified Hiroshima Kasei wordmark on white with the
product title. Keep project files and save state together, with layout, theme
and language controls on the right. The language control is a single button
that names the language it switches to, written in that language (`English`
while the UI is Japanese, `日本語` while it is English). Operational feedback and SAM status belong
in the footer. The blue primary action is distinct from green success and
red errors; state is always named in text.

Use the [smiling camera icon](../frontend/public/inspection-camera.svg) for the application shortcut and browser tab. Use the company wordmark for the header, not as the small desktop icon.

Capture is in the camera header; Open PDF is in the drawing header. When a drawing folder is configured, Choose Drawing sits beside Open PDF (or replaces it in folder-only mode, where it becomes the primary action). Settings opens from the header as a modal dialog with six sections in the order they depend on each other: Google Drive connection, drawings, save location, camera and calibration, outlining (SAM), and this program (version and automatic update). Signing in to Google takes effect at once and says so; everything else waits for Save settings. State is shown with text chips (Available, Not set, Model file needed), never by color alone. On the camera page the live picture stays beside the controls; a slider acts at once, a typed number when it is finished, and unsaved values are named and asked about before closing.

Camera calibration opens from Settings as its own page: the uncorrected camera picture stays on the left while steps 1 to 3 scroll on the right. Red and green cells show where the board is still missing, green dots the corners found, a blue outline the crop. The camera panel states in one line whether captures are flattened, or why not.

The automatic outline shows one message above the accept button: green edge when it only needs a look, amber when it needs a check or did not work, always with the next step in words. The accept button comes first in that section and is scrolled into view, because it is often the only click left.

The upload state stands beside the save state, never instead of it: waiting, sending, saved in Drive (a link to the file), or the reason why not with a button to send again.

In live view, the segmentation section starts collapsed and opens on capture. The
empty drawing explains how to start or resume; viewing controls appear once
there is a drawing or an accepted sample.

## Interaction and accessibility

Keep all labels in Japanese and English, including status and resize controls.
Use semantic buttons and labeled form controls, visible keyboard focus,
textual state indicators and live feedback. Dialogs contain keyboard focus,
close on Escape and restore focus. The camera remains contained and unzoomed;
PDF viewing controls must not mutate persisted sample placement. Physical
calibration is not implied by the overlay scale or display pixels.
