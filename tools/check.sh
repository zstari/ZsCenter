#!/bin/sh
# ZsCenter local checks: JS syntax, JSON validity, logic tests.
set -eu
cd "$(dirname "$0")/.."
for f in zscenter@zstari/applet.js zscenter@zstari/zscenterLogic.js \
         zscenter@zstari/zscenterControls.js zscenter@zstari/zscenterTranslations.js \
         tests/logic.test.js; do
    node --check "$f"
    echo "syntax ok: $f"
done
python3 -m json.tool zscenter@zstari/metadata.json > /dev/null
python3 -m json.tool zscenter@zstari/settings-schema.json > /dev/null
echo "json ok: metadata.json, settings-schema.json"
python3 - <<'PY'
import xml.etree.ElementTree as ET
for f in ("zscenter@zstari/icons/zscenter-symbolic.svg",
          "zscenter@zstari/icons/zscenter-dnd-symbolic.svg"):
    ET.parse(f)
    print("svg ok:", f)
PY
node tests/logic.test.js
python3 - <<'PY'
import gettext, io, json, pathlib, re, sys
sys.path.insert(0, "tools")
from importlib import util
spec = util.spec_from_file_location("buildmo", "tools/build-mo.py")
bm = util.module_from_spec(spec); spec.loader.exec_module(bm)
used = set(re.findall(r'_\("([^"]+)"\)',
                      pathlib.Path("zscenter@zstari/applet.js").read_text()))
# Settings labels/tooltips are translated through the same domain
# (cinnamon-settings ExtensionCore.translate), so they belong in po/mo too.
schema = json.loads(pathlib.Path("zscenter@zstari/settings-schema.json").read_text())
used |= {v[f] for v in schema.values() for f in ("description", "tooltip") if f in v}
used |= {k for v in schema.values() for k in v.get("options", {})}
for lang in ("hu", "en"):
    po = bm.parse_po(pathlib.Path(f"zscenter@zstari/po/{lang}.po").read_text())
    keys = {k for k in po if k}
    assert keys == used, f"{lang}.po mismatch: missing={used-keys} extra={keys-used}"
    assert all(po[k] for k in keys), f"{lang}.po has empty translation"
    mo = pathlib.Path(f"locale/{lang}/LC_MESSAGES/zscenter@zstari.mo").read_bytes()
    trans = gettext.GNUTranslations(io.BytesIO(mo))
    for k in keys:
        assert trans.gettext(k) == po[k], f"{lang}.mo mismatch: {k!r}"
    print(f"i18n ok: {lang} ({len(keys)} strings, po and mo match code)")
pot = bm.parse_po(pathlib.Path("zscenter@zstari/po/zscenter.pot").read_text())
assert {k for k in pot if k} == used, "zscenter.pot mismatch"
print("i18n ok: zscenter.pot")
# Regression guard (0.2.0): en.po once carried Hungarian msgstr for the
# newest strings, which mixed the live UI. English entries must be
# plain ASCII unless the msgid itself is not.
en = bm.parse_po(pathlib.Path("zscenter@zstari/po/en.po").read_text())
bad = [k for k, v in en.items() if k and k.isascii() and not v.isascii()]
assert not bad, f"en.po has non-English translations: {bad}"
print("i18n ok: en.po contains no Hungarian strings")
PY
python3 tools/build-translations.py --check
python3 tools/check-width.py
python3 - <<'PY'
# Load-safety guard (0.2.8): the 0.2.7 applet failed to load live.
# Ban APIs that do not exist in the target GJS/Cinnamon 6.8 or are
# risky at import/constructor time, and unguarded accessible_name.
import pathlib, re, sys
banned = [
    "make_directory_with_parents_async", "load_contents_async",
    "replace_contents_async", "query_info_async", "enumerate_children_async",
    "structuredClone", "Object.hasOwn", "Object.groupBy",
    "replaceAll", "findLast", "toSorted", "toReversed",
    "Promise.allSettled", "globalThis",
]
bad = []
for f in pathlib.Path("zscenter@zstari").glob("*.js"):
    text = f.read_text()
    for name in banned:
        if name in text:
            bad.append(f"{f}: banned API {name}")
    if re.search(r"\.at\s*\(", text):
        bad.append(f"{f}: banned API .at()")
    for i, line in enumerate(text.splitlines(), 1):
        if ".accessible_name" in line and "_setAccessible" not in line \
                and "actor.accessible_name" not in line:
            bad.append(f"{f}:{i}: unguarded accessible_name")
if bad:
    print("\n".join(bad)); sys.exit(1)
print("load-safety ok: no banned APIs, accessible_name guarded")
PY

python3 - <<'PY'
# Constructor-safety guard (0.2.9): the 0.2.7/0.2.8 applet failed
# to load live and the error was swallowed. Every constructor
# stage must be guarded with stack logging, fields must exist
# before settings bind, and the fallback must open a menu.
import pathlib, sys
text = pathlib.Path("zscenter@zstari/applet.js").read_text()
required = [
    "function logStageError(context, e)",
    "e.stack",
    'this._stage("settings"',
    'this._stage("menu"',
    'this._stage("notification signal"',
    "class ZsCenterFallbackApplet",
    "_buildFallbackMenu",
    "this._entries = [];",
]
missing = [r for r in required if r not in text]
if text.index("this._entries = [];") > text.index("new Settings.AppletSettings"):
    missing.append("fields initialised before settings bind")
if "constructor failed, fallback applet" in text:
    missing.append("silent constructor catch removed")
if missing:
    print("constructor-safety FAILED:", missing); sys.exit(1)
print("constructor-safety ok: stages guarded, stack logged, fallback menu")
PY

python3 - <<'PY'
# Base-class collision guard (0.3.0): the 0.2.7-0.2.9 applet never
# loaded live because the constructor assigned to _panelHeight,
# a getter-only property of the Cinnamon 6.8 Applet base class
# (js/ui/applet.js, tag 6.8.7: "get _panelHeight()"). Own fields
# and methods must never reuse a base-class name: assignment to a
# getter-only property throws, assignment to a base field shadows
# Cinnamon state, and a same-named method overrides base behaviour.
# Only the documented override hooks may reuse a base name.
import pathlib, re, sys
base_fields = {
    # Applet
    "actor", "_allowedLayout", "_applet_tooltip", "_menuManager",
    "_applet_context_menu", "panel", "_order", "_newOrder",
    "_panelLocation", "locationLabel", "_newPanelId",
    "_newPanelLocation", "_applet_enabled", "_orientation",
    "_lastIconType", "_iconSize", "instance_id", "_uuid", "_meta",
    "_dragging", "_draggable", "_applet_tooltip_text",
    "context_menu_item_remove", "context_menu_separator",
    "context_menu_item_about", "context_menu_item_configure",
    "_panelEditModeChangedId", "_panelSizeChangeId",
    "_panelIconSizeChangeId",
    # IconApplet / TextIconApplet
    "_applet_icon_box", "_applet_icon", "_applet_label",
    "_layoutBin", "show_label_in_vertical_panels",
}
base_getters = {"_panelHeight", "_scaleMode"}
base_methods = {
    "_init", "_addStyleClass", "_getPanelInfo", "_setAppletReactivity",
    "_onDragBegin", "_onDragEnd", "_onDragCancelled", "getDragActor",
    "getDragActorSource", "_onButtonPressEvent", "set_applet_tooltip",
    "set_applet_enabled", "on_applet_middle_clicked",
    "on_applet_instances_changed", "on_applet_added_to_panel_internal",
    "on_applet_reloaded", "_onAppletRemovedFromPanel",
    "setOrientationInternal", "setOrientation", "setAllowedLayout",
    "getAllowedLayout", "on_orientation_changed", "getPanelIconSize",
    "on_panel_height_changed_internal", "on_panel_height_changed",
    "on_panel_icon_size_changed_internal", "on_panel_icon_size_changed",
    "confirmRemoveApplet", "finalizeContextMenu", "_", "highlight",
    "openAbout", "configureApplet",
    "set_applet_icon_name", "set_applet_icon_symbolic_name",
    "set_applet_icon_path", "set_applet_icon_symbolic_path",
    "_ensureIcon", "_setStyle", "set_show_label_in_vertical_panels",
    "set_applet_label", "hide_applet_label", "hideLabel", "showLabel",
    "hide_applet_icon",
    # Signals.addSignalMethods(Applet.prototype)
    "connect", "disconnect", "emit",
}
allowed_overrides = {
    "constructor", "on_applet_clicked", "on_applet_added_to_panel",
    "on_applet_removed_from_panel",
}
banned_assign = base_fields | base_getters | base_methods
text = pathlib.Path("zscenter@zstari/applet.js").read_text()
bad = []
for i, line in enumerate(text.splitlines(), 1):
    code = line.split("//", 1)[0]
    for name in re.findall(r"this\.([A-Za-z_$][A-Za-z0-9_$]*)\s*=(?!=)", code):
        if name in banned_assign:
            bad.append(f"applet.js:{i}: assignment to base-class name this.{name}")
    for name in re.findall(r'_setSetting\("([A-Za-z_$][A-Za-z0-9_$]*)"', code):
        if name in banned_assign:
            bad.append(f"applet.js:{i}: _setSetting writes base-class name {name}")
    if re.search(r"this\._panelHeight\b", code):
        bad.append(f"applet.js:{i}: use of getter-only base property _panelHeight")
for name in re.findall(r"^    (?:async )?([A-Za-z_$][A-Za-z0-9_$]*)\s*\(", text, re.M):
    if name in base_methods and name not in allowed_overrides:
        bad.append(f"applet.js: method {name} overrides a base-class method")
if bad:
    print("\n".join(sorted(set(bad)))); sys.exit(1)
print("base-class collision ok: no own field/method reuses an Applet base name")
PY

python3 - <<'PY'
# Language-persistence guard (0.3.1): the explicit choice lives in
# two stores (Cinnamon settings file, own state.json) and startup
# must reconcile them; a failed bind returns false instead of
# throwing and must be logged, never silently leave "auto".
import pathlib, sys
applet = pathlib.Path("zscenter@zstari/applet.js").read_text()
logic = pathlib.Path("zscenter@zstari/zscenterLogic.js").read_text()
required = [
    ("applet", "Logic.reconcileLanguage("),
    ("applet", "settings bind failed"),
    ("applet", 'getValue("language")'),
    ("applet", 'setValue('),
    ("logic", "function reconcileLanguage(setting, savedLanguage)"),
]
missing = [r for where, r in required
           if r not in (applet if where == "applet" else logic)]
if missing:
    print("language-persistence FAILED:", missing); sys.exit(1)
print("language-persistence ok: stores reconciled, bind failure logged")
PY

python3 - <<'PY'
# Radio-tile guard (0.3.3): tiles must toggle from a fresh live
# read with a pending lock and read-back verification, never by
# negating the cached tile state.
import pathlib, sys
applet = pathlib.Path("zscenter@zstari/applet.js").read_text()
controls = pathlib.Path("zscenter@zstari/zscenterControls.js").read_text()
bad = []
for stale in ("setEnabled(!this._wifi.enabled)",
              "setEnabled(!this._bluetooth.enabled)"):
    if stale in applet:
        bad.append(f"cached-state negation: {stale}")
for required in ("this._wifi.readEnabled()", "this._bluetooth.readEnabled()",
                 "this._wifi.refresh()", "this._bluetooth.refresh()",
                 "mergeDuplicateNotification"):
    if required not in applet:
        bad.append(f"applet missing {required}")
for required in ("readEnabled()", "this.pending = true",
                 "_failSwitch()", "logRadioError", "_scheduleRetry"):
    if required not in controls:
        bad.append(f"controls missing {required}")
if bad:
    print("radio-tile FAILED:", bad); sys.exit(1)
print("radio-tile ok: fresh read, pending lock, verify, error shown")
PY
