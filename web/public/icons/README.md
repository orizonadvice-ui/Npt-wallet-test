# Web app icons

The Onyx mark, the four letters in a square with the stone as their O
(`mark` in `src/components/Logo.tsx`), in `#eceef1` on a flat black tile,
`#0e1013`: `icon-192.png` and `icon-512.png` are rounded tiles for the
`any` purpose, and `icon-maskable-512.png` is full bleed with the mark
inside the safe zone for Android's adaptive icons. `icon-192.png` is also
the Apple touch icon (`web/index.html`).

To render them again (they were drawn as SVG in a browser and saved as
PNG): the mark centred, its letters 64% of the width across on the rounded
tiles and 46% on the maskable one; the tiles' corners 22% of the width.

The manifest's two shortcuts, offered by a long press on the installed
app's icon, have icons of their own: `shortcut-send.png` and
`shortcut-receive.png`, 192 px, full bleed on the same black, with Send's
and Receive's arrows from Tabler (arrow-up-right, arrow-down-left) in
`#eceef1`, drawn at four times their 24 px size with their stroke of 2, so
96 px across the middle.

Small sizes show the stone on its own, which stays clear at 16 px, where
the four letters do not. The browser tab's icon is `public/favicon.svg`.
`icon-32.png`, for the taskbar and title bar of the web app installed on a
computer, is the stone on the same black tile: a copy of the desktop
app's `shells/tauri/icons/32x32.png`
(`docs/DESKTOP-RELEASE.md`, "The app icon").

The Android app's launcher icon is made from these
(`shells/tauri/icons/README.md`): after a change here, make it again.
