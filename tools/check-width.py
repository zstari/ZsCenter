#!/usr/bin/env python3
"""Panel width/height budget check (0.3.3 source-proven St model).

St box model (Cinnamon 6.8.7, src/st/st-theme-node.c
st_theme_node_adjust_preferred_width): CSS width/min-width/max-width
are CONTENT-box widths. The theme node first replaces the natural
content width with `width`, caps it with `max-width`, replaces the
minimum content width with `min-width`, and only then ADDS border
and padding. So outer = content + padding + border, always.

0.3.0 live failure this model now catches: root width 448 meant
448 content + 24 padding = 472 outer (the menu background), while
the DND quick row minimum was 4 x 122 + 3 x 8 = 512 (button width
100 content + 20 padding from the later .zscenter-small-button rule
overriding the quick-button 12px at equal specificity + 2 border).
PopupMenu positions and allocates by NATURAL width (root natural
472 + menu-box border 2 + menu-actor padding 12 = 486), never by
the larger minimum, so the root was allocated at its 536px minimum
inside a 472px background and rows ran 52px past the right edge
(screenshot: background x1339-1810, rows x1351-1862).

This script parses the stylesheet, resolves the cascade for the
class combinations actually used (specificity, then order), and
asserts every row's minimum AND natural outer width fits the root
content box, root min == natural, and the menu background/margins
add up. Text widths use conservative estimates in hu and en.

Height: the panel layout model from zscenterLogic must fit real
monitor heights in every state. The 0.3.1 live failure: measured
non-list chrome with the editor open is 701px (tile rows 3 x 63,
DND 28, critical 30, editor 190, sliders 96, search 34, legend
20, root spacing 90, root padding 24), but the model charged
470 + 175 = 645 and assumed a 40px panel, so at 1080p with a
50px panel the 380px list pushed the menu top and the first tile
row off screen. The negative probe below replays those old
values through the same total formula and must come out OVER.
"""
import json
import pathlib
import re
import sys
import unicodedata

ROOT = pathlib.Path(__file__).resolve().parent.parent
INNER = 424          # root content box; every row spans this
ROOT_PADDING = 24    # 12 + 12
ROOT_OUTER = INNER + ROOT_PADDING          # 448
MENU_BOX_BORDER = 2  # theme .popup-menu-content border 1 + 1
MENU_ACTOR_PADDING = 12  # theme .menu padding 6 + 6
MENU_BACKGROUND = ROOT_OUTER + MENU_BOX_BORDER   # 450
MENU_NATURAL = MENU_BACKGROUND + MENU_ACTOR_PADDING  # 462
TILE_LABEL = 141     # 183 tile content - 34 badge - 8 spacing

css = (ROOT / "zscenter@zstari/stylesheet.css").read_text()
applet = (ROOT / "zscenter@zstari/applet.js").read_text()
logic = (ROOT / "zscenter@zstari/zscenterLogic.js").read_text()

failures = []


def fail(msg):
    failures.append(msg)
    print("width OVER:", msg)


# --- tiny CSS cascade resolver for the selectors we use ---
css_no_comments = re.sub(r"/\*.*?\*/", "", css, flags=re.S)
rules = []  # (selector, specificity, order, {prop: value})
for order, m in enumerate(re.finditer(r"([^{}]+)\{([^{}]*)\}", css_no_comments)):
    decls = {}
    for decl in m.group(2).split(";"):
        if ":" in decl:
            prop, value = decl.split(":", 1)
            decls[prop.strip()] = value.strip()
    for selector in m.group(1).split(","):
        selector = selector.strip()
        if selector:
            rules.append((selector, selector.count("."), order, decls))


def effective(classes, descendant_of=None):
    """Effective declarations for an element with these classes.

    Matches single-class and multi-class selectors whose classes are
    all present, plus descendant selectors when descendant_of (the
    ancestor's classes) is given. Higher specificity wins; ties go
    to the later rule, exactly like St.
    """
    best = {}  # prop -> (specificity, order, value)
    for selector, spec, order, decls in rules:
        parts = selector.split()
        if len(parts) == 1:
            needed = parts[0].split(".")[1:]
            if not needed or not set(needed) <= set(classes):
                continue
        elif len(parts) == 2 and descendant_of is not None:
            ancestor = parts[0].split(".")[1:]
            needed = parts[1].split(".")[1:]
            if not set(ancestor) <= set(descendant_of):
                continue
            if not needed or not set(needed) <= set(classes):
                continue
        else:
            continue
        for prop, value in decls.items():
            key = (spec, order)
            if prop not in best or key >= best[prop][:2]:
                best[prop] = (spec, order, value)
    return {prop: value for prop, (_, _, value) in best.items()}


def px(value):
    m = re.fullmatch(r"(-?\d+(?:\.\d+)?)px", value or "")
    return float(m.group(1)) if m else None


def padding_lr(decls):
    value = decls.get("padding")
    if not value:
        return 0.0
    parts = [px(p) or 0.0 for p in value.split()]
    if len(parts) == 1:
        return 2 * parts[0]
    if len(parts) in (2, 3):
        return 2 * parts[1]
    return parts[1] + parts[3]


def border_lr(decls):
    value = decls.get("border")
    if not value:
        return 0.0
    m = re.search(r"(\d+(?:\.\d+)?)px", value)
    return 2 * float(m.group(1)) if m else 0.0


def outer(decls, content):
    """St content-box: padding and border are added on top."""
    return content + padding_lr(decls) + border_lr(decls)


def fixed_outer(name, classes, descendant_of=None):
    """Outer width of an element with a fixed content width."""
    decls = effective(classes, descendant_of)
    width = px(decls.get("width"))
    if width is None:
        fail(f"{name}: no fixed content width in {classes}")
        return 0.0
    for prop in ("min-width", "max-width"):
        if px(decls.get(prop)) != width:
            fail(f"{name}: {prop} {decls.get(prop)!r} != width {width}px "
                 "(min and natural must agree)")
    return outer(decls, width)


def min_outer(name, classes, descendant_of=None):
    decls = effective(classes, descendant_of)
    return outer(decls, px(decls.get("min-width")) or 0.0)


# --- root and menu chrome ---
root_decls = effective(["zscenter-root"])
if px(root_decls.get("width")) != INNER:
    fail(f"root content width {root_decls.get('width')!r} != {INNER}px")
if px(root_decls.get("min-width")) != INNER or \
        px(root_decls.get("max-width")) != INNER:
    fail("root min/max content width must equal width "
         "(menu allocates by natural, children by minimum)")
if padding_lr(root_decls) != ROOT_PADDING:
    fail(f"root horizontal padding {padding_lr(root_decls)} != {ROOT_PADDING}")
print(f"width ok: root {INNER} content + {ROOT_PADDING} padding = "
      f"{ROOT_OUTER} outer, min == natural")

menu_decls = effective(["popup-menu-content", "zscenter-menu"])
if padding_lr(menu_decls) != 0:
    fail("menu box padding must be zeroed by the two-class selector")
print(f"width ok: menu background {MENU_BACKGROUND}px, actor natural "
      f"{MENU_NATURAL}px, row margin {MENU_BOX_BORDER // 2 + 12}px each side")

# --- fixed rows: minimum outer width must fit the content box ---
tile_outer = fixed_outer("tile", ["zscenter-tile"])
if 2 * tile_outer + 10 != INNER:
    fail(f"tile row {2 * tile_outer + 10:.0f}px != {INNER}px")
else:
    print(f"width ok: tile row 2 x {tile_outer:.0f} + 10 = {INNER}px")

dnd_outer = fixed_outer(
    "dnd quick button", ["zscenter-small-button", "zscenter-dnd-quick-button"])
dnd_decls = effective(["zscenter-small-button", "zscenter-dnd-quick-button"])
if padding_lr(dnd_decls) != 12:
    fail(f"dnd quick button padding {padding_lr(dnd_decls):.0f}px != 12px "
         "(cascade: small-button padding must not override)")
if 4 * dnd_outer + 3 * 8 != INNER:
    fail(f"dnd quick row {4 * dnd_outer + 3 * 8:.0f}px != {INNER}px")
else:
    print(f"width ok: dnd quick row 4 x {dnd_outer:.0f} + 24 = {INNER}px")

toggle_outer = min_outer(
    "group toggle", ["zscenter-small-button", "zscenter-group-toggle"])
delete_outer = min_outer(
    "group delete", ["zscenter-small-button", "zscenter-group-delete"])
if (toggle_outer, delete_outer) != (100, 32):
    fail(f"group toggle/delete outer {toggle_outer:.0f}/{delete_outer:.0f} "
         "!= 100/32")
else:
    print("width ok: group toggle 100px, delete 32px outer")

# Slider control must not carry theme minima into the row.
slider_decls = effective(
    ["popup-menu-item", "zscenter-slider-control"])
if padding_lr(slider_decls) != 0 or px(slider_decls.get("min-width")) != 0:
    fail("slider control theme padding/min-width not zeroed")
drawing_decls = effective(
    ["popup-slider-menu-item"], descendant_of=["zscenter-slider-control"])
if px(drawing_decls.get("min-width")) != 0:
    fail("slider drawing area 15em min-width not zeroed")
if 'add_style_class_name("zscenter-slider-control")' not in applet:
    fail("applet.js does not add zscenter-slider-control")
print("width ok: slider control adds no theme minimum")

# Editor/card content boxes.
for name, classes in (("card", ["zscenter-card"]),
                      ("dnd editor", ["zscenter-dnd-editor"])):
    decls = effective(classes)
    content = INNER - padding_lr(decls) - border_lr(decls)
    if content != 398:
        fail(f"{name} content {content:.0f}px != 398px")
print("width ok: card/editor content 398px inside the 424px row")

# Old border-box values must stay gone.
for bad in ("width: 448px", "max-width: 448px", "width: 207px",
            "min-width: 207px", "max-width: 207px",
            "width: 100px", "min-width: 100px", "max-width: 100px",
            "min-width: 32px"):
    if bad in css:
        fail(f"stylesheet.css still has border-box value {bad!r}")

# --- text fits, hu and en ---
trans_src = (ROOT / "zscenter@zstari/zscenterTranslations.js").read_text()
translations = json.loads(trans_src[trans_src.index("{"):trans_src.rindex("}") + 1])


def char_em(ch):
    base = unicodedata.normalize("NFKD", ch)[0]
    if ch in " ilj.,:;'|!":
        return 0.34
    if base in "mwMW":
        return 0.98
    if base.isupper():
        return 0.74
    if base.isdigit():
        return 0.64
    if ch in "·-–—/()":
        return 0.42
    return 0.60


def text_width(text, pt, bold=False):
    px_ = pt * 96 / 72
    return sum(char_em(c) for c in text) * px_ * (1.06 if bold else 1.0) * 1.08


def small_button_outer(label, pt=10):
    # .zscenter-small-button: padding 4px 10px, 1px border each side,
    # added on top of the text (content-box).
    return text_width(label, pt) + 22


def check(lang, name, width, limit):
    status = "ok" if width <= limit else "OVER"
    print(f"width {status}: {lang} {name} {width:.0f}px / {limit}px")
    if width > limit:
        failures.append(f"{lang} {name} {width:.0f}px > {limit}px")


for lang in ("hu", "en"):
    t = translations[lang]
    for title in ("Wi-Fi", "Bluetooth", "Do Not Disturb",
                  "Night Light", "Airplane Mode"):
        check(lang, f"tile title {t[title]!r}",
              text_width(t[title], 11, bold=True), TILE_LABEL)
    subtitles = [
        t["Off"], t["On"], t["Unavailable"], t["Disabled by hardware"],
        t["Switching…"], t["Error"],
        t["On"] + " · " + t["from sunset"],
        t["On"] + " · 22:00–07:00",
        "22:00–07:00",
        "22–07 · " + t["history"],
        "→23:59 · " + t["history"],
        t["Invalid schedule"],
        t["Schedule is active"],
    ]
    for subtitle in subtitles:
        check(lang, f"tile subtitle {subtitle!r}",
              text_width(subtitle, 9.5), TILE_LABEL)
    # DND quick labels fit the 86px content box.
    for label in ("1 hour", "Until tonight", "Off", "Schedule…"):
        check(lang, f"dnd button label {t[label]!r}",
              text_width(t[label], 9.5), 86)
    # Critical row: wrapping label stretches, toggle at right edge.
    check(lang, "critical toggle", small_button_outer(t["On"]), INNER)
    # Slider card: 26 card padding/border + icon 16 + spacing 10 +
    # label min 92 + spacing 10 + slider minimum 0.
    check(lang, "slider card fixed", 26 + 16 + 10 + 92 + 10, INNER)
    check(lang, "slider unavailable",
          26 + 16 + 10 + text_width(t["Brightness unavailable"], 10.5), INNER)
    # Search row minimum: entry min content 0 + theme padding/border
    # 20, spacing 6, clear button; entry expands to the margin.
    for label in ("Clear all", "Clear shown"):
        check(lang, f"search row min ({t[label]!r})",
              20 + 6 + small_button_outer(t[label]), INNER)
    check(lang, "mute legend one line", text_width(
        t["Quiet: no banner, kept in history · Off: discarded completely"], 10),
        INNER)
    # Group header fixed parts; ellipsizing name (min 0) takes rest.
    check(lang, "group header fixed",
          toggle_outer + toggle_outer + delete_outer + 18, INNER)
    for label in ("Quiet", "Quiet ✓", "Off", "Off ✓"):
        check(lang, f"group toggle label {t[label]!r}",
              text_width(t[label], 10), 78)
    check(lang, "group delete label", text_width("✕", 10), 10)
    # Entry card fixed parts; label min-width 0, stretches.
    check(lang, "entry card fixed",
          26 + 8 + small_button_outer("✕"), INNER)
    # Schedule editor rows inside the 398px editor content box.
    day_min = sum(text_width(t[d], 10) + 6
                  for d in ("Mo", "Tu", "We", "Th", "Fr", "Sa", "Su")) + 6 * 4
    check(lang, "days row min", day_min, 398)
    # Time entry: 72 content + 16 own padding + 2 theme border = 90.
    check(lang, "time row fixed",
          small_button_outer("−15") + 90 + small_button_outer("+15") + 18, 398)
    check(lang, "editor message", text_width(
        t["Invalid schedule"] + ": " + t["Select at least one day"], 9.5), 398)
    # Fallback label: 320 content + 24 padding.
    check(lang, "fallback label", 320 + 24, INNER)

# Alignment markers: every root row spans the full width.
for marker in ('"zscenter-tile-row", x_expand: true',
               '"zscenter-dnd-row zscenter-dnd-quick-row"',
               '"zscenter-card zscenter-slider-card", x_expand: true',
               '"zscenter-search-row", x_expand: true',
               '"zscenter-list", x_expand: true',
               '"zscenter-group-header", x_expand: true',
               '"zscenter-entry", x_expand: true',
               'x_align: St.Align.START, x_fill: true',
               'nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END',
               'Logic.formatCount(group.entries.length)',
               'deleteButton.y_expand = false',
               '"zscenter-empty"',
               'x_align: Clutter.ActorAlign.FILL',
               'tile.button.tooltip_text = full'):
    ok = marker in applet
    print(f"align {'ok' if ok else 'MISSING'}: {marker}")
    if not ok:
        failures.append(f"alignment: applet.js missing {marker!r}")
list_decls = effective(["zscenter-list"])
if padding_lr(list_decls) != 0:
    failures.append("alignment: .zscenter-list side padding insets cards")
else:
    print("align ok: list cards share the panel margins (side padding 0)")

# Height model mirrors zscenterLogic.panelLayout.
def logic_const(name):
    m = re.search(rf"var {name} = (\d+);", logic)
    assert m, f"zscenterLogic.js missing {name}"
    return int(m.group(1))


chrome_closed = logic_const("PANEL_CHROME_CLOSED")
chrome_editor = logic_const("PANEL_CHROME_EDITOR")
menu_chrome = logic_const("PANEL_MENU_CHROME")
safety = logic_const("PANEL_SAFETY")
compact_saving = logic_const("PANEL_COMPACT_SAVING")
hide_history_saving = logic_const("PANEL_HIDE_HISTORY_SAVING")
hide_sliders_saving = logic_const("PANEL_HIDE_SLIDERS_SAVING")
list_min = logic_const("LIST_MIN_HEIGHT")
list_max = logic_const("LIST_MAX_HEIGHT")

# Measured chrome must be charged, not the old underestimate.
if (chrome_closed, chrome_editor) < (501, 200):
    failures.append(
        f"height: chrome {chrome_closed}+{chrome_editor} below measured 501+200")
if menu_chrome != 14:
    failures.append(f"height: menu chrome {menu_chrome} != 14 (actor padding+border)")


def panel_layout(monitor, editor, panel):
    budget = monitor - panel - menu_chrome - safety
    chrome = chrome_closed + (chrome_editor if editor else 0)
    lst = budget - chrome
    if lst >= 220:
        return min(list_max, lst), False, False, False, chrome
    chrome -= compact_saving
    lst = budget - chrome
    if lst >= list_min:
        return min(list_max, lst), True, False, False, chrome
    chrome -= hide_history_saving
    if budget >= chrome:
        return 0, True, True, False, chrome
    chrome -= hide_sliders_saving
    return 0, True, True, True, chrome


for monitor in (600, 720, 768, 900, 1080, 1440):
    for editor in (False, True):
        for panel in (40, 50):
            lst, compact, hide_hist, hide_sliders, chrome = \
                panel_layout(monitor, editor, panel)
            total = chrome + lst + menu_chrome + panel
            status = "ok" if total <= monitor else "OVER"
            print(f"height {status}: monitor {monitor}px "
                  f"editor={'open' if editor else 'closed'} panel {panel}px "
                  f"list {lst}px compact={compact} hideHistory={hide_hist} "
                  f"hideSliders={hide_sliders} total {total}px")
            if total > monitor:
                failures.append(
                    f"height: {monitor}px editor={editor} panel={panel} "
                    f"total {total}px")
            if lst and not list_min <= lst <= list_max:
                failures.append(f"height: list {lst}px out of bounds")

# Live case must keep a usable, non-compact list.
lst, compact, hide_hist, _, _ = panel_layout(1080, True, 50)
if compact or hide_hist or lst < 240:
    failures.append(f"height: 1080p editor-open list {lst}px compact={compact}")

# Negative probe: the 0.3.1 values through the same total formula
# must be flagged OVER (645 chrome + 380 list + 14 menu + 50 panel
# = 1089 > 1080, the clipped first tile row).
old_total = (470 + 175) + 380 + menu_chrome + 50
print(f"height negative probe: 0.3.1 model total {old_total}px / 1080px "
      f"({'OVER as expected' if old_total > 1080 else 'NOT FLAGGED'})")
if old_total <= 1080:
    failures.append("height: negative probe failed to flag 0.3.1 model")

# Compact mode and visibility wiring must exist in CSS and applet.
for marker in (".zscenter-root.zscenter-compact",
               ".zscenter-compact .zscenter-tile",
               ".zscenter-compact .zscenter-dnd-editor"):
    if marker not in css:
        failures.append(f"height: stylesheet missing {marker!r}")
for marker in ("Logic.panelLayout(", '"zscenter-compact"',
               "layout.hideHistory", "layout.hideSliders"):
    if marker not in applet:
        failures.append(f"height: applet.js missing {marker!r}")
print("height ok: compact CSS and layout wiring present")

if failures:
    print("WIDTH CHECK FAILED:", "; ".join(failures))
    sys.exit(1)
print("width ok: St content-box model, every row minimum and natural "
      "width fits the 424px root content box in hu and en, "
      "panel height fits 600px and up in every state")
