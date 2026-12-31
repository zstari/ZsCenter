# Installing ZsCenter 0.3.3

Version 0.3.3 merges identical notifications repeated within five
minutes into one history entry with a count (critical
notifications never merge), fixes stuck Wi-Fi/Bluetooth tiles by
reading the live radio state before switching, verifying the
result, showing errors on the tile and re-reading state when the
panel opens, and makes Airplane Mode save an unavailable radio as
unknown so restore never overwrites it.

ZsCenter is a Cinnamon applet for Linux Mint 27 with Cinnamon 6.8.
It replaces the stock Notifications applet; do not run both at
the same time. No administrator rights are needed.

## First install

1. Optional but recommended: back up your panel settings.

   ```bash
   dconf dump /org/cinnamon/ > ~/cinnamon-panel-backup.txt
   ```

2. Unpack the release archive and copy the files:

   ```bash
   mkdir -p ~/.local/share/cinnamon/applets
   cp -r zscenter@zstari ~/.local/share/cinnamon/applets/
   mkdir -p ~/.local/share/locale/hu/LC_MESSAGES ~/.local/share/locale/en/LC_MESSAGES
   cp locale/hu/LC_MESSAGES/zscenter@zstari.mo ~/.local/share/locale/hu/LC_MESSAGES/
   cp locale/en/LC_MESSAGES/zscenter@zstari.mo ~/.local/share/locale/en/LC_MESSAGES/
   ```

3. Open **System Settings → Applets**. Remove the stock
   **Notifications** applet from the panel and add **ZsCenter**.
4. If ZsCenter does not appear, log out and back in.

## Upgrade

History and settings are kept during an upgrade. Keep the old
applet folder as a dated backup outside the applets folder, copy
in the new version, then log out and back in so it loads:

```bash
mkdir -p ~/.local/share/cinnamon/applets ~/.local/share/cinnamon/zscenter-backups
for d in ~/.local/share/cinnamon/applets/zscenter@zstari.bak-*; do
  [ -d "$d" ] && mv "$d" ~/.local/share/cinnamon/zscenter-backups/
done
if [ -d ~/.local/share/cinnamon/applets/zscenter@zstari ]; then
  mv ~/.local/share/cinnamon/applets/zscenter@zstari \
    ~/.local/share/cinnamon/zscenter-backups/zscenter@zstari.bak-$(date +%Y%m%d-%H%M%S)
fi
cp -r zscenter@zstari ~/.local/share/cinnamon/applets/
mkdir -p ~/.local/share/locale/hu/LC_MESSAGES ~/.local/share/locale/en/LC_MESSAGES
cp locale/hu/LC_MESSAGES/zscenter@zstari.mo ~/.local/share/locale/hu/LC_MESSAGES/
cp locale/en/LC_MESSAGES/zscenter@zstari.mo ~/.local/share/locale/en/LC_MESSAGES/
```

Do not reload the applet in place on Wayland; logging out and
back in is the reliable way to load a new version.

## Language

The panel follows the system language by default. To force
Hungarian or English, right-click the ZsCenter icon on the panel,
choose **Configure**, and set **Language / Nyelv** there. If the setting already shows the language you want but
the panel uses the other one, switch to the other language and
back once. The settings window itself follows the system
language.

## Remove and restore

1. Open **System Settings → Applets**, remove ZsCenter from the
   panel and put the stock **Notifications** applet back.
2. Delete the applet folder and translation files:

   ```bash
   rm -rf ~/.local/share/cinnamon/applets/zscenter@zstari \
     ~/.local/share/locale/hu/LC_MESSAGES/zscenter@zstari.mo \
     ~/.local/share/locale/en/LC_MESSAGES/zscenter@zstari.mo
   ```

3. Notification history is separate. Delete it too if you do not
   want to keep it:

   ```bash
   rm -rf ~/.local/state/zscenter
   ```

4. Only if the panel does not restore itself, load the backed-up
   Cinnamon settings and log out and back in. Cinnamon setting
   changes made since the backup are reverted as well:

   ```bash
   dconf load /org/cinnamon/ < ~/cinnamon-panel-backup.txt
   ```
