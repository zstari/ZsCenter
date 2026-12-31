# ZsCenter

Értesítésközpont és vezérlőközpont Cinnamon asztali környezethez.

[ English description ](README.md)

![ZsCenter panel](screenshots/zscenter-panel.png)

A ZsCenter a gyári Cinnamon Értesítések applet helyére való: egy
panelben ad csoportosított értesítési előzményt és telefonos
jellegű gyorsvezérlőket. Linux Mint 27 és Cinnamon 6.8 rendszerre
készült.

## Funkciók

- Alkalmazásonként csoportosított értesítési előzmény kereséssel,
  egyenkénti, csoportos és teljes törléssel
- Az öt percen belül ismétlődő azonos értesítések egy
  előzménybejegyzésbe vonódnak össze darabszámmal; a kritikus
  értesítések sosem vonódnak össze
- Olvasatlan darabszám a panelikon mellett
- Ne zavarjanak mód kapcsolóval, 1 órás és estig tartó
  időzítéssel, valamint a panelben szerkeszthető heti
  ütemezéssel
- A kritikus értesítések átmehetnek a Ne zavarjanak módon
  (állítható)
- Állítható banner-megjelenési idő a normál és alacsony
  sürgősségű értesítéseknél, automatikus elrejtés a kritikus
  bannereknél
- Alkalmazásonkénti némítás: a **Csendes** banner nélkül az
  előzménybe teszi az értesítést, a **Ki** teljesen eldobja
- Vezérlőcsempék Wi-Fi, Bluetooth, Ne zavarjanak, Éjjeli fény és
  Repülőgép mód kapcsolásához, hangerő- és fényerőcsúszkával. A
  rádiócsempék kapcsolás előtt a valós állapotot olvassák, az
  eredményt visszaellenőrzik, a hibát a csempén jelzik, és
  panelnyitáskor újraolvasnak
- Állítható billentyűparancsok
- Magyar és angol felület

Az előzmény alapból 3 napig marad meg, a beállításokban
állítható.

## Követelmények

- Linux Mint 27
- Cinnamon 6.8

Más Cinnamon-verzió nem támogatott.

## Telepítés

Töltsd le a kiadási csomagot, csomagold ki, majd másold az
appletet és a fordításfájlokat a saját felhasználói mappáidba:

```bash
mkdir -p ~/.local/share/cinnamon/applets
cp -r zscenter@zstari ~/.local/share/cinnamon/applets/
mkdir -p ~/.local/share/locale/hu/LC_MESSAGES ~/.local/share/locale/en/LC_MESSAGES
cp locale/hu/LC_MESSAGES/zscenter@zstari.mo ~/.local/share/locale/hu/LC_MESSAGES/
cp locale/en/LC_MESSAGES/zscenter@zstari.mo ~/.local/share/locale/en/LC_MESSAGES/
```

Ezután a **Rendszerbeállítások → Applettek** alatt vedd le a
panelről a gyári **Értesítések** appletet, és tedd ki a
**ZsCenter** appletet. A kettő nem futhat egyszerre. Ha a
ZsCenter nem jelenik meg, jelentkezz ki és vissza.

A frissítés, a nyelvbeállítás és az eltávolítás lépései a
[TELEPITES.md](TELEPITES.md) fájlban vannak.

## Adatvédelem

Az értesítési előzmény csak a saját gépeden tárolódik a
`~/.local/state/zscenter/` mappában, szigorú fájljogosultságokkal.
Képet nem tárol, a szöveg hossza korlátozott, értesítésszöveg
naplóba soha nem kerül. A ZsCenterben nincs telemetria, és saját
hálózati kérést sem küld. A rendszervezérlés D-Bus vagy
rendszerbeállítási úton történik; shell-parancsot nem futtat.

## Ismert korlátok

- A Ne zavarjanak mód belső Cinnamon értesítési utat használ,
  hogy a némított értesítések is megmaradjanak az előzményben.
  Ha egy későbbi Cinnamon-frissítés ezt megváltoztatja, a
  ZsCenter előzmény-módra áll vissza az értesítések elrontása
  helyett, és ezt a csempe jelzi is.
- A lejárt értesítések eredeti műveletgombjai az előzményből nem
  indíthatók.
- A Wi-Fi és Bluetooth csempe a rádiót kapcsolja ki és be;
  hálózathoz csatlakozni, eszközt párosítani és jelszót kezelni
  nem tud.

## Eltávolítás

A **Rendszerbeállítások → Applettek** alatt vedd le a ZsCentert a
panelről, és tedd vissza a gyári **Értesítések** appletet. Ezután
töröld az appletmappát és a fordításfájlokat:

```bash
rm -rf ~/.local/share/cinnamon/applets/zscenter@zstari \
  ~/.local/share/locale/hu/LC_MESSAGES/zscenter@zstari.mo \
  ~/.local/share/locale/en/LC_MESSAGES/zscenter@zstari.mo
```

Az előzmény külön van; ha nem akarod megtartani, töröld a
`~/.local/state/zscenter` mappát is.

## Fejlesztés

```bash
tools/check.sh
```

Szintaxis-, fordítás-, elrendezés- és logikaellenőrzést futtat.

## Licenc

MIT. Lásd: [LICENSE](LICENSE).
