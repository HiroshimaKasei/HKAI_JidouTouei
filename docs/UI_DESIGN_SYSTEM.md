# Industrial Precision Workstation

The light interface prioritizes the drawing and camera image over decoration. It
uses flat surfaces, restrained borders, and Japanese-capable system fonts with
IBM Plex Sans for Latin text and numbers.

See the [Japanese screen-by-screen guide](user_guide/AI自動投影_かんたん操作ガイド.html) and the [simplified pane map](user_guide/assets/画面構成.svg). Guide images use synthetic parts, never factory captures.

## Tokens

| Purpose | Color |
| --- | --- |
| Primary / hover / soft | `#315F78` / `#23485D` / `#EAF2F6` |
| Background / surface / secondary surface | `#F2F5F7` / `#FFFFFF` / `#F6F8FA` |
| Text / secondary / divider / control border | `#20313C` / `#516572` / `#D1DCE2` / `#788B96` |
| Selection / selection background | `#2563EB` / `#EFF6FF` |
| Success / warning / danger | `#18794E` / `#A45A00` / `#B42318` |
| Camera / PDF surroundings | `#202528` / `#E6E9EB` |

These are UI colors only. Saved contour colors and line styles are independent
of the theme and must never be replaced by theme defaults.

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
product title. Keep project files and save state together, with layout and
language controls on the right. Operational feedback and SAM status belong
in the footer. The blue primary action is distinct from green success and
red errors; state is always named in text.

Use the [smiling camera icon](../frontend/public/inspection-camera.svg) for the application shortcut and browser tab. Use the company wordmark for the header, not as the small desktop icon.

Capture is in the camera header; Open PDF is in the drawing header. In live
view, the segmentation section starts collapsed and opens on capture. The
empty drawing explains how to start or resume; viewing controls appear once
there is a drawing or an accepted sample.

## Interaction and accessibility

Keep all labels in Japanese and English, including status and resize controls.
Use semantic buttons and labeled form controls, visible keyboard focus,
textual state indicators and live feedback. Dialogs contain keyboard focus,
close on Escape and restore focus. The camera remains contained and unzoomed;
PDF viewing controls must not mutate persisted sample placement. Physical
calibration is not implied by the overlay scale or display pixels.
