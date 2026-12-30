#!/usr/bin/env python3
"""Compile ZsCenter .po files to .mo without msgfmt (pure stdlib).

Usage: python3 tools/build-mo.py
Reads zscenter@zstari/po/{hu,en}.po, writes
locale/{hu,en}/LC_MESSAGES/zscenter@zstari.mo and verifies each file
by reading it back with gettext and comparing every string.
"""
import gettext
import io
import pathlib
import re
import struct
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
DOMAIN = "zscenter@zstari"


def parse_po(text):
    """Minimal .po parser: msgid/msgstr pairs, multiline strings."""
    entries = {}
    msgid = msgstr = None
    state = None

    def unquote(line):
        return _unescape(line.strip()[1:-1])

    def flush():
        if msgid is not None:
            entries[msgid] = msgstr or ""

    for raw in text.splitlines():
        line = raw.strip()
        if line.startswith("msgid "):
            flush()
            msgid, msgstr, state = unquote(line[6:]), None, "id"
        elif line.startswith("msgstr "):
            msgstr, state = unquote(line[7:]), "str"
        elif line.startswith('"') and state:
            if state == "id":
                msgid += unquote(line)
            else:
                msgstr = (msgstr or "") + unquote(line)
    flush()
    return entries


def _unescape(s):
    return (s.replace("\\n", "\n").replace("\\t", "\t")
             .replace('\\"', '"').replace("\\\\", "\\"))


def compile_mo(entries):
    """Standard GNU gettext .mo layout, little-endian."""
    keys = sorted(entries)
    ids = b""
    strs = b""
    offsets = []
    for key in keys:
        id_bytes = key.encode("utf-8")
        str_bytes = entries[key].encode("utf-8")
        offsets.append((len(ids), len(id_bytes), len(strs), len(str_bytes)))
        ids += id_bytes + b"\x00"
        strs += str_bytes + b"\x00"
    n = len(keys)
    key_start = 28
    value_start = key_start + n * 8
    ids_start = value_start + n * 8
    strs_start = ids_start + len(ids)
    out = struct.pack("<Iiiiiii", 0x950412DE, 0, n, key_start, value_start, 0, 0)
    for id_off, id_len, _, _ in offsets:
        out += struct.pack("<ii", id_len, ids_start + id_off)
    for _, _, str_off, str_len in offsets:
        out += struct.pack("<ii", str_len, strs_start + str_off)
    out += ids + strs
    return out


def main():
    ok = True
    for lang in ("hu", "en"):
        po_path = ROOT / "zscenter@zstari" / "po" / f"{lang}.po"
        entries = parse_po(po_path.read_text(encoding="utf-8"))
        # Header entry must carry a charset for gettext to decode UTF-8.
        header = entries.get("", "")
        if "charset=UTF-8" not in header:
            entries[""] = header + "Content-Type: text/plain; charset=UTF-8\n"
        mo = compile_mo(entries)
        out_path = ROOT / "locale" / lang / "LC_MESSAGES" / f"{DOMAIN}.mo"
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_bytes(mo)
        # Verify by reading back and comparing every string.
        trans = gettext.GNUTranslations(io.BytesIO(mo))
        for msgid, msgstr in entries.items():
            if msgid and trans.gettext(msgid) != (msgstr or msgid):
                print(f"MISMATCH {lang}: {msgid!r}")
                ok = False
        print(f"mo ok: {out_path.relative_to(ROOT)} "
              f"({len(entries) - 1} strings, {len(mo)} bytes)")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
