# Crop And Lock for GNOME

A Linux take on the PowerToys **Crop And Lock** utility, built as a GNOME Shell extension and shipped as a single AppImage.
Select any part of a window and either get a **live, cropped copy** of it or **crop the window itself** down to that part, while it keeps working.

- Works on **GNOME Shell 50**: Wayland (tested) and X11.
- Weighs nothing at runtime: it runs inside GNOME Shell, with no background process.
- Starts automatically on every login.
- One ~190 KB file to install, update and uninstall.

| Select a region | Thumbnail mode | Reparent mode |
|---|---|---|
| ![Selecting a region](docs/selecting.png) | ![Live cropped thumbnail](docs/thumbnail.png) | ![Cropped, zoomed live window](docs/reparent.png) |

> Not affiliated with Microsoft or PowerToys. This is an independent re-implementation of the idea for GNOME.

---

## Contents

- [Features](#features)
- [Requirements](#requirements)
- [Install](#install)
- [Usage](#usage)
- [Command-line options](#command-line-options)
- [Changing the hotkeys](#changing-the-hotkeys)
- [Uninstall](#uninstall)
- [Updating](#updating)
- [How it works](#how-it-works)
- [Limitations](#limitations)
- [Troubleshooting](#troubleshooting)
- [Building from source](#building-from-source)
- [Testing](#testing)
- [Project layout](#project-layout)
- [License](#license)

---

## Features

### Thumbnail mode: `Super + Ctrl + Shift + T`

Creates a live, view-only copy of the selected region in its own framed window, which floats above other windows.

- **Live:** it updates as the original window changes, and keeps showing the same region when the original window moves or resizes.
- **Title bar:** shows `Crop: <window title>`.
  - Drag it to move the copy.
  - Click **×** to close.
  - Double-click to jump to the original window.
- **Resizing:** drag any edge or corner, or scroll over it. The content scales without stretching (aspect ratio kept), and the opposite edge stays anchored.
- **Cleanup:** the copy closes itself when the original window closes, and hides while the Activities overview is open.

### Reparent mode: `Super + Ctrl + Shift + R`

Crops the **real window** down to the selected region. The app keeps working: you can click and type inside it.

- **Frame:** the cropped window gets its own frame and stays above other windows.
  - Drag the title bar to move it.
  - Drag any edge or corner to zoom the view in or out. The original window's real size is never changed.
- **Clicks:** a click inside the crop reaches the app at exactly the right spot, at any zoom level. A click outside the crop goes to whatever is behind it.
- **Restoring:** click **×**, or press `Super + Ctrl + Shift + R` again on the window. Either one restores the window to its original look and size.
- **Hiding:** the frame hides when the window is minimized, on another workspace, or in the overview. The zoom level survives minimize and restore.

### Selecting a region

1. Focus the window you want to crop.
2. Press a hotkey. The window dims.
3. Drag a rectangle over the part you want and release.

To cancel a selection, press **Esc**, right-click, or press the hotkey again. A selection you walk away from cancels itself after **30 seconds**, so mouse and keyboard input can never stay locked.

---

## Requirements

- GNOME Shell **50**. Other versions are not tested, and `metadata.json` only declares `50`.
- `libfuse2` to run the AppImage. Most desktops already have it. If not:
  ```bash
  sudo apt install libfuse2
  ```
- `gsettings`, `gnome-extensions` and `notify-send`. All of these ship with GNOME.

---

## Install

1. Download `CropAndLock-x86_64.AppImage` and put it somewhere permanent, for example `~/Applications/`.
2. Make it executable and run it:
   ```bash
   chmod +x CropAndLock-x86_64.AppImage
   ./CropAndLock-x86_64.AppImage
   ```
3. **Log out and log back in once.** GNOME on Wayland only loads new extensions at login.

The AppImage copies the extension to `~/.local/share/gnome-shell/extensions/crop-lock@local`, enables it, and adds itself to autostart (`~/.config/autostart/crop-lock.desktop`).

The autostart entry points at the AppImage's current location. **If you move the AppImage, run it once more from its new location.**

---

## Usage

| Action | How |
|---|---|
| Make a live cropped thumbnail | Focus a window, press `Super+Ctrl+Shift+T`, drag a box |
| Crop the window itself | Focus a window, press `Super+Ctrl+Shift+R`, drag a box |
| Cancel a selection | `Esc`, right-click, or press the hotkey again |
| Move a thumbnail or cropped window | Drag its title bar |
| Resize | Drag an edge or corner (thumbnail: the scroll wheel works too) |
| Close a thumbnail | Click **×** |
| Focus the original window | Double-click the thumbnail's title bar |
| Restore a cropped window | Click **×**, or press `Super+Ctrl+Shift+R` on it |

---

## Command-line options

```text
Usage: CropAndLock-x86_64.AppImage [OPTION]

  (none)        Install or update the extension, enable it, and start it on every login.
  --uninstall   Disable and remove the extension and the autostart entry.
  --autostart   Same as no option, but silent (used by the login autostart entry).
  --help, -h    Show help.
```

When you run it without options, a desktop notification tells you the current state: whether it is running, or whether you need to log out once.

---

## Changing the hotkeys

The hotkeys are GSettings keys:

```bash
SCHEMAS=~/.local/share/gnome-shell/extensions/crop-lock@local/schemas
gsettings --schemadir $SCHEMAS set org.gnome.shell.extensions.crop-lock thumbnail-hotkey "['<Super><Alt>t']"
gsettings --schemadir $SCHEMAS set org.gnome.shell.extensions.crop-lock reparent-hotkey  "['<Super><Alt>r']"
```

Changes take effect immediately, with no logout. To see the current values:

```bash
gsettings --schemadir $SCHEMAS list-recursively org.gnome.shell.extensions.crop-lock
```

---

## Uninstall

```bash
./CropAndLock-x86_64.AppImage --uninstall
```

This disables the extension, removes it from `~/.local/share/gnome-shell/extensions/`, and deletes the autostart entry. Log out once to unload it fully, then delete the AppImage.

---

## Updating

Replace the AppImage with the new one and run it.

GNOME keeps an extension's code in memory for the whole session. If you run a new version while an old one is loaded, the AppImage therefore **does not** enable it straight away, because that would run the old code. Instead it installs the new files and shows:

> Updated. Log out and back in once to load the new version.

At the next login the autostart entry enables the fresh copy.

---

## How it works

On Wayland, a normal application cannot see or control other applications' windows, by design. Only the compositor can. That's why Crop And Lock runs **inside GNOME Shell** as an extension, and the AppImage only installs and manages it.

- **Selection.** A dimmed overlay covers the focused window and takes a modal input grab. Every way out destroys the overlay, which always releases the grab: finishing, Esc, right-click, the hotkey, the window closing, an error, or the 30 s timeout.
- **Thumbnail.** A `Clutter.Clone` of the window's actor sits inside a clipped container in a chrome frame. The crop offset is calculated from the window's frame and buffer rectangles. Those update together, so the region stays correct while the window moves.
- **Reparent.** Wayland has no real reparenting, so instead the extension:
  - clips the window's own actor (`set_clip`), which limits both painting and input picking to the crop;
  - scales and translates the actor to zoom it. Mutter maps pointer input through the actor transform, so clicks still land on the right pixel;
  - marks the window *always on top*;
  - draws a frame around the crop out of four reactive strips. Clicks inside the crop still reach the window.

  Some GNOME behaviours needed workarounds:
  - **Garbage outside the crop.** Mutter skips painting whatever an opaque window covers. With the window clipped, that area would show garbage, so the window's opacity is set to 254, which turns that culling off for it.
  - **Minimize/restore animations** reset the window's scale, translation and opacity when they finish. The extension re-applies its values once the animation ends.
  - **Window placement.** If Mutter refuses to put the real window where the frame wants it (for example past a screen edge), a visual offset covers the difference.

---

## Limitations

- **GNOME only.** It is a GNOME Shell extension, so it does not run on KDE, Sway, Hyprland and so on.
- **One logout per install or update.** This is a GNOME Shell rule for extensions, not something this project can avoid.
- **Reparent mode is emulated.** The window is cropped and zoomed in place, not moved into a new window, so:
  - pop-up menus and tooltips the app opens appear at the real window's position and size;
  - the window overview and Alt+Tab preview show the whole window.
- **The frames are drawn by the extension, not by a real app.** That means:
  - the thumbnail does not appear in Alt+Tab or the dock;
  - neither frame can be resized with GNOME's own Super+middle-drag (use the frame's edges instead).
- **Fullscreen apps** that bypass compositing (direct scanout) may ignore the crop while fullscreen.

---

## Troubleshooting

**Nothing happens when I press the hotkey.**
Check that the extension is loaded:
```bash
gnome-extensions info crop-lock@local
```
- `State: ACTIVE` means it is running.
- Any other state, or `doesn't exist`, means you need to log out and back in once.

**I want to see errors.**
```bash
journalctl --user -b _COMM=gnome-shell | grep -iE "crop-lock|JS ERROR" | tail -20
```

**Is it installed more than once?**
```bash
find / -xdev -type d -name "crop-lock@local" 2>/dev/null
gsettings get org.gnome.shell enabled-extensions
ls ~/.config/autostart/ | grep crop
```
Only `~/.local/share/gnome-shell/extensions/crop-lock@local` is loaded by GNOME. A source checkout and its `AppDir/` copy are not loaded.

**The screen looks stuck dimmed.**
This can't happen with the current version: a selection always releases input on Esc, right-click, the hotkey, or after 30 seconds. If you are on an older build, update.

---

## Building from source

Requirements: `squashfs-tools` (`mksquashfs`), `glib-compile-schemas`, and an AppImage type-2 runtime saved at `build/runtime-x86_64`.

```bash
./build.sh            # writes CropAndLock-x86_64.AppImage
```

The runtime here uses xz-compressed squashfs and needs `libfuse2`. One way to get it is to take the runtime part of any existing type-2 AppImage:

```bash
head -c $(./Some.AppImage --appimage-offset) ./Some.AppImage > build/runtime-x86_64
```

To develop without the AppImage, link the extension directly into place, then log out and back in:

```bash
ln -sfn "$PWD/crop-lock@local" ~/.local/share/gnome-shell/extensions/crop-lock@local
gnome-extensions enable crop-lock@local
```

---

## Testing

The end-to-end tests run a **separate, headless GNOME Shell** with its own `HOME`, D-Bus session and runtime directory, so they never touch your desktop and **need no logout**.

```bash
cd test
./run_shell.sh &            # start isolated headless GNOME Shell (1280x800 virtual monitor)
python3 test_croplock.py    # ~75 s, ends with "ALL PASS"
```

How the tests work:
- **Input:** simulated through Clutter virtual keyboard and pointer devices.
- **Driving and inspecting:** `org.gnome.Shell.Eval`, enabled only inside the test shell by the test-only `testhook@local` extension.
- **Visual checks:** screenshots of the test shell, checked pixel by pixel. They land in `test/shots/`.
- **Test window:** `testwin.py` draws four coloured quadrants and logs every click it receives, so the tests can prove input lands on the right pixel after cropping and zooming.

What the tests cover:

- **Selection:** cancelling with Esc, the hotkey and right-click; ignoring tiny selections; auto-cancel after 30 s.
- **Thumbnail:**
  - creation and frame placement;
  - correct content after the source window moves;
  - moving by the title bar;
  - corner and left-edge resize, with the aspect ratio kept;
  - the resize cursor, scroll resize and the close button;
  - closing itself when the source window closes.
- **Reparent:**
  - painting and input both clipped;
  - frame placement, and moving by the title bar;
  - zooming by edge and corner without resizing the real window;
  - clicks mapped to the same app pixel after zooming;
  - anchoring of the opposite edge;
  - the zoom surviving minimize/restore;
  - placement past screen constraints, with no rendering garbage;
  - restoring with × and with the hotkey.
- **Disabling the extension** cleans up every thumbnail and crop.

---

## Project layout

```text
crop-lock@local/          GNOME Shell extension (the actual tool)
  extension.js            selection, thumbnail and reparent logic
  metadata.json
  schemas/                GSettings schema for the hotkeys
AppDir/                   AppImage contents
  AppRun                  install / update / uninstall / --help launcher
  crop-lock.desktop, crop-lock.svg
build.sh                  builds CropAndLock-x86_64.AppImage
build/runtime-x86_64      AppImage runtime (not committed, see .gitignore)
test/
  run_shell.sh            isolated headless GNOME Shell
  test_croplock.py        end-to-end tests
  drive.py                input simulation, state, screenshots, pixel helpers
  testwin.py              coloured, click-logging test window
  testhook@local/         test-only helper extension (never shipped)
docs/                     screenshots used in this README
```

---

## License

[MIT](LICENSE) © 2026 Himanshu-369
