# Changelog / Változásnapló

## 0.3.3

### English

- Identical notifications repeated within five minutes now merge
  into one history entry with a count; critical notifications
  never merge
- Fixed stuck Wi-Fi and Bluetooth tiles: switching reads the live
  radio state first, locks while pending, verifies the result,
  shows errors on the tile, re-reads state when the panel opens
  and retries failed connections a limited number of times
- Airplane Mode saves an unavailable radio as unknown and never
  overwrites it on restore; a stale saved airplane state clears
  when a radio comes back on externally

### Magyar

- Az öt percen belül ismétlődő azonos értesítések most egy
  előzménybejegyzésbe vonódnak össze darabszámmal; a kritikus
  értesítések sosem vonódnak össze
- Javítva a beragadt Wi-Fi és Bluetooth csempe: a kapcsolás előbb
  a valós rádióállapotot olvassa, kapcsolás közben zárol, az
  eredményt visszaellenőrzi, a hibát a csempén jelzi,
  panelnyitáskor újraolvas, és a sikertelen kapcsolódást
  korlátozottan újrapróbálja
- A Repülőgép mód az elérhetetlen rádiót ismeretlenként menti,
  és visszaállításkor nem írja felül; a régi mentett
  repülőállapot törlődik, ha egy rádió külsőleg visszakapcsol

## 0.3.2

### English

First public release.

- Notification history grouped by application, with search,
  deletion and unread count
- Do Not Disturb with timers and a weekly schedule, critical
  notifications can pass through
- Adjustable banner display time and automatic hiding of
  critical banners
- Quiet and Off muting per application
- Wi-Fi, Bluetooth, Do Not Disturb, Night Light and Airplane Mode
  tiles, volume and brightness sliders
- Hungarian and English interface
- Panel height fits the screen in every state, including with
  the schedule editor open; short screens get a compact layout
- Local-only history, no telemetry, no network requests

### Magyar

Első nyilvános kiadás.

- Alkalmazásonként csoportosított értesítési előzmény kereséssel,
  törléssel és olvasatlan darabszámmal
- Ne zavarjanak mód időzítéssel és heti ütemezéssel, a kritikus
  értesítések átmehetnek
- Állítható banner-megjelenési idő és a kritikus bannerek
  automatikus elrejtése
- Csendes és Ki némítás alkalmazásonként
- Wi-Fi, Bluetooth, Ne zavarjanak, Éjjeli fény és Repülőgép mód
  csempe, hangerő- és fényerőcsúszka
- Magyar és angol felület
- A panel magassága minden állapotban elfér a képernyőn, nyitott
  ütemezésszerkesztővel is; alacsony képernyőn kompakt
  elrendezés lép be
- Csak helyi előzmény, telemetria és hálózati kérés nélkül
