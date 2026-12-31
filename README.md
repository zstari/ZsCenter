# ZsCenter

Notification center and control center for the Cinnamon desktop.

[ Magyar leírás ](README.hu.md)

![ZsCenter panel](screenshots/zscenter-panel-en.png)

ZsCenter replaces the stock Cinnamon Notifications applet with one
panel that combines grouped notification history and phone-style
quick controls. It is made for Linux Mint 27 with Cinnamon 6.8.

## Features

- Notification history grouped by application, with search and
  per-notification, per-group and clear-all deletion
- Identical notifications repeated within five minutes merge into
  one history entry with a count; critical notifications never
  merge
- Unread count next to the panel icon
- Do Not Disturb with a switch, 1-hour and until-tonight timers,
  and a weekly schedule editable in the panel
- Critical notifications can pass through Do Not Disturb
  (adjustable)
- Adjustable banner display time for normal and low urgency
  notifications, and automatic hiding for critical banners
- Per-application muting: **Quiet** keeps notifications in history
  without a banner, **Off** discards them completely
- Control tiles for Wi-Fi, Bluetooth, Do Not Disturb, Night Light
  and Airplane Mode, plus volume and brightness sliders. Radio
  tiles read the live state before switching, verify the result,
  show errors on the tile and re-read state when the panel opens
- Adjustable keyboard shortcuts
- Hungarian and English interface

History is kept for 3 days by default and can be adjusted in
settings.

## Requirements

- Linux Mint 27
- Cinnamon 6.8

Other Cinnamon versions are not supported.

## Install

Download the release archive, unpack it, then copy the applet and
translation files into your user folders:

```bash
mkdir -p ~/.local/share/cinnamon/applets
cp -r zscenter@zstari ~/.local/share/cinnamon/applets/
mkdir -p ~/.local/share/locale/hu/LC_MESSAGES ~/.local/share/locale/en/LC_MESSAGES
cp locale/hu/LC_MESSAGES/zscenter@zstari.mo ~/.local/share/locale/hu/LC_MESSAGES/
cp locale/en/LC_MESSAGES/zscenter@zstari.mo ~/.local/share/locale/en/LC_MESSAGES/
```

Then open **System Settings → Applets**, remove the stock
**Notifications** applet from the panel and add **ZsCenter**.
The two must not run at the same time. If ZsCenter does not
appear, log out and back in.

See [INSTALL.md](INSTALL.md) for upgrade, language and removal
steps.

## Privacy

Notification history is stored only on your computer in
`~/.local/state/zscenter/`, with restrictive file permissions.
No images are stored, text length is limited, and notification
text is never written to a log. ZsCenter has no telemetry and
makes no network requests of its own. System controls use D-Bus
or system settings; no shell commands are run.

## Known limitations

- Do Not Disturb uses an internal Cinnamon notification path so
  silenced notifications can still be kept in history. If a future
  Cinnamon update changes that internal path, ZsCenter falls back
  to history-only mode instead of breaking notifications, and the
  Do Not Disturb tile says so.
- Expired notifications cannot run their original action buttons
  from history.
- Wi-Fi and Bluetooth tiles switch the radios on and off; they do
  not join networks, pair devices or handle passwords.

## Remove

Remove ZsCenter from the panel under **System Settings → Applets**
and put the stock **Notifications** applet back. Then delete the
applet folder and translation files:

```bash
rm -rf ~/.local/share/cinnamon/applets/zscenter@zstari \
  ~/.local/share/locale/hu/LC_MESSAGES/zscenter@zstari.mo \
  ~/.local/share/locale/en/LC_MESSAGES/zscenter@zstari.mo
```

History is separate; delete `~/.local/state/zscenter` as well if
you do not want to keep it.

## Development

```bash
tools/check.sh
```

Runs syntax, translation, layout and logic checks.

## License

MIT. See [LICENSE](LICENSE).
