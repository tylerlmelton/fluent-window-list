# Fluent Window List

A Windows 11-style grouped window list applet for the Cinnamon desktop, forked from Cinnamon's default `grouped-window-list@cinnamon.org`.

![Fluent Window List](screenshots/screenshot1.png)

## Features

- **Windows 11 Fluent Taskbar Tiles**: Floating rounded app tiles with full-panel-height click targets (Fitts's Law) and smooth hover, focus, and pressed states.
- **Animated Pill Indicators**: Edge pill indicators that smoothly expand from a short neutral pill (running) to a wide accent pill (focused), or warm amber when demanding attention.
- **Automatic System Theme & Accent Sync**: Automatically detects your active Cinnamon theme's light/dark polarity and accent color and updates live when you switch themes.
- **Stacked Multi-Window Cards**: Subtle layered card edge behind grouped apps with multiple open windows (toggleable in settings).
- **Click Press Bounce**: Subtle Windows 11-style icon press and release bounce animation (toggleable in settings).
- **Fluent Hover Previews & Context Menu**: Rounded thumbnail preview flyouts with app icon headers, red-hover close buttons, and system-accent focused window outlines, plus Fluent-styled right-click menus.
- **Blur Cinnamon Compatible**: Works with the [Blur Cinnamon](https://github.com/klangman/BlurCinnamon) extension for both right-click menus and window thumbnail preview popups (including proper hover-peek layering).
- **Super+\<number\> Shortcuts & Keycap Overlays**: Launch or switch to apps with `Super+1`–`9`, `Super+0`, and optional numpad (`Super+KP_1`–`KP_0`), with automatic Fluent keycap number badges when holding `Super` and a pinned-apps-only indexing mode.
- **Panel & HiDPI Support**: Supports top, bottom, left, and right panels as well as HiDPI scaling.

## Installation

Clone this repository directly into your Cinnamon applets directory using the applet UUID as the folder name:

```bash
git clone https://github.com/tylerlmelton/fluent-window-list.git ~/.local/share/cinnamon/applets/fluent-window-list@tylerlmelton
```

Then:

1. Open **System Settings → Applets**.
2. Optionally remove the default **Grouped window list** applet from your panel.
3. Add **Fluent Window List** to your panel.
4. Restart Cinnamon if needed (`Alt+F2` → type `r` → `Enter`).

> **Tip:** Enable **Panel edit mode** and place **Fluent Window List** in the **center zone** of your bottom panel for a centered Windows 11 taskbar layout.

## Configuration

Right-click any app button → **Applet preferences → Configure...** to customize:

- Button horizontal padding
- Stacked card effect for grouped windows
- Icon press bounce animation
- Window count & notification badges
- Hover thumbnails, hover peek, hotkeys, and click/scroll actions

## Credits & License

Derived from the Cinnamon desktop's built-in `grouped-window-list@cinnamon.org` applet by the Linux Mint / Cinnamon team.

Licensed under the **GNU General Public License v3.0** — see [LICENSE](LICENSE) for details.
