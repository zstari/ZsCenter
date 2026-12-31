# A ZsCenter 0.3.3 telepítése

A 0.3.3 az öt percen belül ismétlődő azonos értesítéseket egy
előzménybejegyzésbe vonja össze darabszámmal (a kritikus
értesítések sosem vonódnak össze), javítja a beragadt
Wi-Fi/Bluetooth csempéket a valós rádióállapot kapcsolás előtti
olvasásával, visszaellenőrzéssel, csempén jelzett hibával és
panelnyitáskori újraolvasással, a Repülőgép mód pedig az
elérhetetlen rádiót ismeretlenként menti, hogy visszaállításkor
ne írja felül.

A ZsCenter Cinnamon-applet Linux Mint 27 és Cinnamon 6.8
rendszerre. A gyári Értesítések applet helyére való; a kettő nem
futhat egyszerre. Rendszergazdai jog nem kell hozzá.

## Első telepítés

1. Nem kötelező, de ajánlott: mentsd el a panelbeállításaidat.

   ```bash
   dconf dump /org/cinnamon/ > ~/cinnamon-panel-backup.txt
   ```

2. Csomagold ki a kiadási csomagot, és másold be a fájlokat:

   ```bash
   mkdir -p ~/.local/share/cinnamon/applets
   cp -r zscenter@zstari ~/.local/share/cinnamon/applets/
   mkdir -p ~/.local/share/locale/hu/LC_MESSAGES ~/.local/share/locale/en/LC_MESSAGES
   cp locale/hu/LC_MESSAGES/zscenter@zstari.mo ~/.local/share/locale/hu/LC_MESSAGES/
   cp locale/en/LC_MESSAGES/zscenter@zstari.mo ~/.local/share/locale/en/LC_MESSAGES/
   ```

3. Nyisd meg a **Rendszerbeállítások → Applettek** részt. Vedd le
   a panelről a gyári **Értesítések** appletet, és tedd ki a
   **ZsCenter** appletet.
4. Ha a ZsCenter nem jelenik meg, jelentkezz ki és vissza.

## Frissítés

Frissítéskor az előzmény és a beállítások megmaradnak. A régi
appletmappát dátumos biztonsági másolatként az applettek mappáján
kívül tartsd meg, másold be az új változatot, majd jelentkezz ki
és vissza, hogy betöltődjön:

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

Wayland alatt ne töltsd újra helyben az appletet; kijelentkezés
és visszajelentkezés a megbízható mód az új változat
betöltésére.

## Nyelv

A panel alapból a rendszer nyelvét követi. A magyar vagy angol
felülethez kattints jobb gombbal a ZsCenter panelikonjára,
válaszd a **Beállítások** pontot, és ott állítsd be a
**Language / Nyelv** lehetőséget. Ha a beállítás már a kívánt nyelvet mutatja, de a
panel a másikat használja, válts egyszer a másik nyelvre és
vissza. A beállításablak maga a rendszer nyelvét követi.

## Eltávolítás és visszaállítás

1. A **Rendszerbeállítások → Applettek** alatt vedd le a
   ZsCentert a panelről, és tedd vissza a gyári **Értesítések**
   appletet.
2. Töröld az appletmappát és a fordításfájlokat:

   ```bash
   rm -rf ~/.local/share/cinnamon/applets/zscenter@zstari \
     ~/.local/share/locale/hu/LC_MESSAGES/zscenter@zstari.mo \
     ~/.local/share/locale/en/LC_MESSAGES/zscenter@zstari.mo
   ```

3. Az értesítési előzmény külön van. Ha nem akarod megtartani,
   töröld azt is:

   ```bash
   rm -rf ~/.local/state/zscenter
   ```

4. Csak ha a panel magától nem áll vissza, töltsd vissza az
   elmentett Cinnamon-beállításokat, majd jelentkezz ki és
   vissza. A mentés óta történt Cinnamon-beállításváltozások is
   visszaállnak:

   ```bash
   dconf load /org/cinnamon/ < ~/cinnamon-panel-backup.txt
   ```
