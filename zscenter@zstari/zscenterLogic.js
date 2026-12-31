// ZsCenter - pure logic, no Cinnamon/GI dependencies.
// Loaded by applet.js through imports.searchPath (Cinnamon xlet pattern)
// and by tests/logic.test.js under node. Keep it dependency-free.

var MAX_TITLE_LENGTH = 200;
var MAX_BODY_LENGTH = 1000;
var MAX_ENTRIES = 500;
var URGENCY_CRITICAL = 3; // MessageTray.Urgency.CRITICAL in Cinnamon 6.8

function stripMarkup(text) {
    if (typeof text !== "string")
        return "";
    return text
        .replace(/<[^>]*>/g, "")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, "&")
        .replace(/[ \t]+/g, " ")
        .trim();
}

function truncate(text, maxLength) {
    if (text.length <= maxLength)
        return text;
    return text.slice(0, Math.max(0, maxLength - 1)).trimEnd() + "…";
}

function sanitizeTitle(text) {
    return truncate(stripMarkup(text).replace(/\s*\n\s*/g, " "), MAX_TITLE_LENGTH);
}

function sanitizeBody(text) {
    return truncate(stripMarkup(text), MAX_BODY_LENGTH);
}

// Same sanitisation Cinnamon 6.8 messageTray.js _isAppEnabled() applies
// before building the per-app GSettings path. Keep in sync with upstream.
function appSettingsId(appId) {
    if (!appId || typeof appId !== "string")
        return null;
    let id = appId;
    if (id.endsWith(":flatpak"))
        id = id.slice(0, -8);
    if (id.endsWith(".desktop"))
        id = id.slice(0, -8);
    id = id.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    return id || null;
}

function appKey(appId, appName) {
    return appSettingsId(appId) || ("name:" + stripMarkup(appName || "").toLowerCase());
}

let _entryCounter = 0;
function makeEntry(fields, now) {
    _entryCounter++;
    return {
        id: (now || Date.now()) + "-" + _entryCounter,
        appKey: fields.appKey || appKey(fields.appId, fields.appName),
        appId: fields.appId || null,
        appName: truncate(stripMarkup(fields.appName || ""), 80) || "?",
        title: sanitizeTitle(fields.title || ""),
        body: sanitizeBody(fields.body || ""),
        urgency: typeof fields.urgency === "number" ? fields.urgency : 1,
        time: now || Date.now(),
        read: false,
        suppressed: !!fields.suppressed,
        count: 1
    };
}

var DUPLICATE_MERGE_WINDOW_MS = 5 * 60 * 1000;

// Repeated identical notifications (a phone reconnecting sends the
// same status several times) merge into the newest history entry
// when app, title, body and silenced state all match inside the
// window. Only the newest entry can absorb a repeat, so the same
// text after another notification stays a separate entry. Critical
// notifications never merge. Returns the merged entry or null.
function mergeDuplicateNotification(entries, fields, now) {
    if (!Array.isArray(entries) || !entries.length || !fields)
        return null;
    const at = typeof now === "number" && isFinite(now) ? now : Date.now();
    const newest = entries[0];
    const urgency = typeof fields.urgency === "number" ? fields.urgency : 1;
    if (!newest || urgency >= URGENCY_CRITICAL ||
        (typeof newest.urgency === "number" && newest.urgency >= URGENCY_CRITICAL))
        return null;
    if (typeof newest.time !== "number" || at < newest.time ||
        at - newest.time > DUPLICATE_MERGE_WINDOW_MS)
        return null;
    const candidate = makeEntry(fields, at);
    if (candidate.appKey !== newest.appKey ||
        candidate.title !== newest.title ||
        candidate.body !== newest.body ||
        candidate.suppressed !== !!newest.suppressed)
        return null;
    newest.count = Math.min(9999,
        (typeof newest.count === "number" && newest.count >= 1
            ? Math.floor(newest.count) : 1) + 1);
    newest.time = at;
    newest.read = false;
    newest.urgency = Math.max(
        typeof newest.urgency === "number" ? newest.urgency : 1, urgency);
    if (!newest.appId && candidate.appId)
        newest.appId = candidate.appId;
    return newest;
}

// retentionDays: 0 means "session only" (nothing is kept across restarts,
// handled by the caller not persisting); here it prunes everything older
// than the current session start when sessionStart is given.
function pruneEntries(entries, now, retentionDays, sessionStart) {
    // Null-safe (0.2.9): a settings callback firing before the
    // history field exists must not throw inside the constructor.
    if (!Array.isArray(entries))
        return [];
    let cutoff;
    if (retentionDays > 0)
        cutoff = now - retentionDays * 24 * 60 * 60 * 1000;
    else
        cutoff = sessionStart || now;
    let kept = entries.filter(e => e && typeof e.time === "number" && e.time >= cutoff);
    kept.sort((a, b) => b.time - a.time);
    if (kept.length > MAX_ENTRIES)
        kept = kept.slice(0, MAX_ENTRIES);
    return kept;
}

function normalizeForSearch(text) {
    return (text || "")
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "");
}

function searchEntries(entries, query) {
    if (!Array.isArray(entries))
        return [];
    const q = normalizeForSearch((query || "").trim());
    if (!q)
        return entries.slice();
    return entries.filter(e =>
        normalizeForSearch(e.appName).includes(q) ||
        normalizeForSearch(e.title).includes(q) ||
        normalizeForSearch(e.body).includes(q));
}

// Groups newest-first; groups ordered by their newest entry.
function groupEntries(entries) {
    if (!Array.isArray(entries))
        return [];
    const byKey = new Map();
    const sorted = entries.slice().sort((a, b) => b.time - a.time);
    for (const entry of sorted) {
        if (!byKey.has(entry.appKey))
            byKey.set(entry.appKey, {
                appKey: entry.appKey,
                appId: entry.appId || null,
                appName: entry.appName,
                entries: [],
                unread: 0
            });
        const group = byKey.get(entry.appKey);
        group.entries.push(entry);
        if (!entry.read)
            group.unread++;
        if (!group.appId && entry.appId)
            group.appId = entry.appId;
    }
    return Array.from(byKey.values());
}

function unreadCount(entries) {
    if (!Array.isArray(entries))
        return 0;
    return entries.reduce((n, e) => n + (e.read ? 0 : 1), 0);
}

function removeEntry(entries, id) {
    if (!Array.isArray(entries))
        return [];
    return entries.filter(e => e.id !== id);
}

function removeGroup(entries, key) {
    if (!Array.isArray(entries))
        return [];
    return entries.filter(e => e.appKey !== key);
}

function markAllRead(entries) {
    if (!Array.isArray(entries))
        return;
    for (const e of entries)
        e.read = true;
    return entries;
}

// "22:00" -> minutes since midnight, or null when invalid.
function parseTimeHHMM(text) {
    if (typeof text !== "string")
        return null;
    const m = text.trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
    if (!m)
        return null;
    return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
}

// Minutes since midnight -> "22:00". Wraps around midnight; null when
// the input is not a finite number.
function formatTimeHHMM(minutes) {
    if (typeof minutes !== "number" || !isFinite(minutes))
        return null;
    const total = ((Math.round(minutes) % 1440) + 1440) % 1440;
    const hh = Math.floor(total / 60);
    const mm = total % 60;
    return (hh < 10 ? "0" : "") + hh + ":" + (mm < 10 ? "0" : "") + mm;
}

// User input from the panel editor: "7:05" and "07:05" are accepted and
// normalised to "07:05"; anything else returns null so the caller can
// reject it and keep the previous value.
function normalizeTimeInput(text) {
    const minutes = parseTimeHHMM(text);
    return minutes === null ? null : formatTimeHHMM(minutes);
}

// Step a "HH:MM" time by delta minutes, wrapping around midnight
// (23:45 + 15 -> "00:00"). Null when the input time is invalid.
function stepTimeHHMM(text, deltaMinutes) {
    const minutes = parseTimeHHMM(text);
    if (minutes === null || typeof deltaMinutes !== "number" || !isFinite(deltaMinutes))
        return null;
    return formatTimeHHMM(minutes + deltaMinutes);
}

// A schedule range is usable when both ends parse and differ; equal
// start/end would mean "never" or "always", so the editor rejects it.
function isValidScheduleRange(start, end) {
    const s = parseTimeHHMM(start);
    const e = parseTimeHHMM(end);
    return s !== null && e !== null && s !== e;
}

function isOvernightRange(start, end) {
    const s = parseTimeHHMM(start);
    const e = parseTimeHHMM(end);
    return s !== null && e !== null && s > e;
}

// Toggle one ISO weekday (Mon=1..Sun=7) in a day list. Returns a new
// sorted array; invalid days leave the list unchanged.
function toggleDay(days, day) {
    const current = parseDays(days);
    if (typeof day !== "number" || day < 1 || day > 7)
        return current;
    if (current.includes(day))
        return current.filter(d => d !== day);
    return current.concat([day]).sort((a, b) => a - b);
}

// [1,2,3,4,5] -> "1,2,3,4,5" (the settings-schema entry format).
function formatDays(days) {
    return parseDays(days).join(",");
}

// "1,2,3,4,5" (ISO weekdays, Mon=1..Sun=7) -> [1,2,3,4,5]; invalid parts dropped.
function parseDays(text) {
    if (Array.isArray(text))
        return Array.from(new Set(text.filter(d => d >= 1 && d <= 7)))
            .sort((a, b) => a - b);
    if (typeof text !== "string")
        return [];
    const days = [];
    for (const part of text.split(/[,\s]+/)) {
        const d = parseInt(part, 10);
        if (d >= 1 && d <= 7 && !days.includes(d))
            days.push(d);
    }
    return days.sort();
}

function isoWeekday(date) {
    const d = date.getDay(); // 0=Sun
    return d === 0 ? 7 : d;
}

// Schedule: {enabled, start:"22:00", end:"07:00", days:[1..7]}
// Overnight ranges belong to the day they start on: Friday 22:00-07:00
// covers Saturday 03:00, but not Saturday 23:00 unless Saturday is listed.
function isScheduleActive(schedule, date) {
    if (!schedule || !schedule.enabled)
        return false;
    const start = parseTimeHHMM(schedule.start);
    const end = parseTimeHHMM(schedule.end);
    const days = parseDays(schedule.days);
    if (start === null || end === null || start === end || days.length === 0)
        return false;
    const minutes = date.getHours() * 60 + date.getMinutes();
    if (start < end)
        return days.includes(isoWeekday(date)) && minutes >= start && minutes < end;
    // Overnight.
    if (minutes >= start)
        return days.includes(isoWeekday(date));
    if (minutes < end) {
        // Calendar-day subtraction, not 24 hours: on the spring DST
        // day (23 hours) 24h ago is still the same calendar day in
        // the small hours, which picked the wrong weekday (0.2.7).
        const yesterday = new Date(date.getFullYear(), date.getMonth(),
            date.getDate() - 1);
        return days.includes(isoWeekday(yesterday));
    }
    return false;
}

// config: {manual: bool, until: epochMs|null, schedule: {...}}
function dndState(config, now) {
    const date = new Date(now);
    if (config.until && now < config.until)
        return { active: true, reason: "until", until: config.until };
    if (config.manual)
        return { active: true, reason: "manual", until: null };
    if (isScheduleActive(config.schedule, date))
        return { active: true, reason: "schedule", until: null };
    return { active: false, reason: null, until: null };
}

// Milliseconds until the DND state next flips, or null if it never does
// within the next 8 days. Minute-resolution scan; cheap and exact enough
// for a timer that only refreshes the tile icon.
function msUntilDndChange(config, now) {
    const current = dndState(config, now).active;
    if (config.until && now < config.until && !config.manual &&
        !isScheduleActive(config.schedule, new Date(config.until)))
        return config.until - now;
    const step = 60 * 1000;
    const limit = now + 8 * 24 * 60 * 60 * 1000;
    for (let t = now + step; t <= limit; t += step) {
        if (dndState(config, t).active !== current)
            return t - now;
    }
    return null;
}

function endOfToday(now) {
    const d = new Date(now);
    d.setHours(23, 59, 59, 999);
    return d.getTime();
}

// Airplane mode: turning on saves the current radio states and switches
// both off; turning off restores exactly what was saved (never blindly
// switches everything on). A radio that is unavailable has unknown
// state (null): it is saved as unknown and restore never overwrites
// it. current/saved: {wifi: bool|null, bluetooth: bool|null}
function radioState(value) {
    return value === true ? true : value === false ? false : null;
}

function airplaneToggle(current, saved) {
    const cur = current || {};
    if (!isAirplaneOn(cur, saved)) {
        return {
            airplane: true,
            set: { wifi: false, bluetooth: false },
            save: { wifi: radioState(cur.wifi),
                bluetooth: radioState(cur.bluetooth) }
        };
    }
    return {
        airplane: false,
        set: { wifi: radioState(saved.wifi),
            bluetooth: radioState(saved.bluetooth) },
        save: null
    };
}

function isAirplaneOn(current, saved) {
    if (!saved || typeof saved !== "object")
        return false;
    const cur = current || {};
    return cur.wifi !== true && cur.bluetooth !== true;
}

// A saved airplane state is stale once a radio is back on outside
// airplane restore (manual tile, stock app, wake): keeping it would
// make the tile claim airplane mode and restore old states later.
function clearStaleAirplaneSaved(current, saved) {
    if (!saved || typeof saved !== "object")
        return null;
    const cur = current || {};
    if (cur.wifi === true || cur.bluetooth === true)
        return null;
    return { wifi: radioState(saved.wifi),
        bluetooth: radioState(saved.bluetooth) };
}

// Decide whether a banner is suppressed (history still records it).
// The critical bypass applies to Do Not Disturb only: an app the user
// explicitly set to "quiet" stays quiet even for critical banners.
function shouldSuppress(options) {
    if (options.quietApps && options.quietApps.includes(options.appKey))
        return true;
    if (!options.dndActive)
        return false;
    if (options.urgency >= URGENCY_CRITICAL && options.criticalBypassesDnd)
        return false;
    return true;
}

// Decimal hours (GSettings night-light-schedule-from/to, e.g. 22.5)
// -> "22:30". Null for anything outside 0..24.
function formatDecimalHour(value) {
    if (typeof value !== "number" || !isFinite(value) || value < 0 || value > 24)
        return null;
    return formatTimeHHMM(Math.round(value * 60));
}

// Night light tile state. The enabled switch alone does not mean the
// screen is tinted right now: with a schedule the tint only applies
// inside the window, so the subtitle says which kind of "on" it is.
// Returns {kind: "off"|"auto"|"manual", from, to} (from/to "HH:MM").
function nightLightInfo(night) {
    if (!night || !night.enabled)
        return { kind: "off", from: null, to: null };
    if (night.scheduleAutomatic)
        return { kind: "auto", from: null, to: null };
    const from = formatDecimalHour(night.scheduleFrom);
    const to = formatDecimalHour(night.scheduleTo);
    if (from === null || to === null)
        return { kind: "auto", from: null, to: null };
    return { kind: "manual", from: from, to: to };
}

// Critical banner auto-hide. Stock Cinnamon never hides a critical
// banner on its own (messageTray _updateState excludes critical
// notifications from expiry), so ZsCenter dismisses it after a set
// time; the history entry and unread count are unaffected.
// Returns the timeout in milliseconds, or null when the banner must
// be left alone (feature off, not critical, or suppressed anyway).
// The duration is clamped to the settings range; invalid values fall
// back to the 30 second default.
function criticalBannerTimeoutMs(options) {
    if (!options || !options.enabled || options.suppressed)
        return null;
    if (typeof options.urgency !== "number" || options.urgency < URGENCY_CRITICAL)
        return null;
    let seconds = options.seconds;
    if (typeof seconds !== "number" || !isFinite(seconds))
        seconds = 30;
    seconds = Math.min(300, Math.max(5, Math.round(seconds)));
    return seconds * 1000;
}

// Normal/low urgency banner display time. Stock Cinnamon hides
// these banners on its own (messageTray _showNotificationCompleted
// arms its own timeout), so a user-set duration must both re-arm
// the tray timeout (to allow longer than stock) and dismiss the
// banner itself (to allow shorter). 0 means: leave the system
// default alone. Critical banners have their own setting and are
// never handled here. Returns milliseconds, or null when the
// banner must be left alone. Positive values clamp to 2..60 s;
// invalid values mean system default.
function bannerTimeoutMs(options) {
    if (!options || options.suppressed)
        return null;
    if (typeof options.urgency !== "number" ||
        options.urgency >= URGENCY_CRITICAL)
        return null;
    let seconds = options.seconds;
    if (typeof seconds !== "number" || !isFinite(seconds) || seconds <= 0)
        return null;
    seconds = Math.min(60, Math.max(2, Math.round(seconds)));
    return seconds * 1000;
}

// Which row each slider shows: the slider itself, or a greyed
// "unavailable" row. A control must never vanish silently.
function sliderRowState(volumeAvailable, brightnessAvailable) {
    return {
        volume: volumeAvailable ? "slider" : "unavailable",
        brightness: brightnessAvailable ? "slider" : "unavailable"
    };
}

// Escape text for Pango markup (entry card is a single markup label).
function escapeMarkup(text) {
    return String(text || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
}

// One history card as a single markup string: bold title, body and
// meta on separate lines. A single wrapping label cannot overlap
// itself; three stacked labels in a scroll view did overlap live
// (0.2.0), because the box allocated less height than the labels
// painted. The body is truncated here so the card height stays
// bounded (about two lines at panel width) without ellipsize,
// which would force single-line height negotiation.
var MAX_CARD_BODY_LENGTH = 160;
var MAX_CARD_TITLE_LENGTH = 80;
var MAX_CARD_BODY_LINES = 3;
function entryCardMarkup(entry, metaText) {
    // Title is truncated on the card too (history keeps up to 200
    // chars): an untruncated title plus many body line breaks made
    // card height unbounded.
    const count = typeof entry.count === "number" && entry.count > 1
        ? Math.min(9999, Math.floor(entry.count)) : 1;
    const title = escapeMarkup((entry.read ? "" : "\u25cf ") +
        truncate(String(entry.title || "").replace(/\s*\n\s*/g, " "),
            MAX_CARD_TITLE_LENGTH) +
        (count > 1 ? " \u00d7" + count : ""));
    let markup = "<b>" + title + "</b>";
    if (entry.body) {
        const lines = String(entry.body).split("\n")
            .map(line => line.trim()).filter(line => line.length > 0);
        let body = lines.slice(0, MAX_CARD_BODY_LINES).join("\n");
        if (lines.length > MAX_CARD_BODY_LINES)
            body += "…";
        markup += "\n" + escapeMarkup(truncate(body, MAX_CARD_BODY_LENGTH));
    }
    markup += "\n<span size=\"small\" alpha=\"70%\">" +
        escapeMarkup(metaText || "") + "</span>";
    return markup;
}

// Interface language: explicit setting wins; "auto" follows the
// system language list (GLib.get_language_names()), Hungarian when
// any entry is Hungarian, English otherwise. The applet ships its
// own dictionary, so the result does not depend on which .mo file
// gettext happened to resolve (0.2.0 live bug: the English catalog
// was used and only its five mistranslated strings showed Hungarian).
function resolveLanguage(setting, languageNames, savedLanguage) {
    if (setting === "hu" || setting === "en")
        return setting;
    // An explicit choice saved in ZsCenter's own state wins over
    // Auto, so the interface language survives a settings reset.
    if (savedLanguage === "hu" || savedLanguage === "en")
        return savedLanguage;
    const names = Array.isArray(languageNames) ? languageNames : [];
    for (const name of names) {
        if (typeof name === "string" && /^hu([_.-]|$)/i.test(name))
            return "hu";
    }
    return "en";
}

// Reconcile the two stores of an explicit language choice at
// startup: the Cinnamon settings value and ZsCenter's own saved
// state. Whichever one still holds "hu"/"en" re-seeds the other,
// so a choice made while the applet was not running (settings
// only) or surviving a settings reset (state only) is not lost.
// Returns the saved value to keep, the settings value to write
// back (null when nothing to write) and whether state changed.
function reconcileLanguage(setting, savedLanguage) {
    const saved = (savedLanguage === "hu" || savedLanguage === "en")
        ? savedLanguage : null;
    if (setting === "hu" || setting === "en")
        return { savedLanguage: setting, settingValue: null,
            changed: saved !== setting };
    if (saved)
        return { savedLanguage: saved, settingValue: saved,
            changed: false };
    return { savedLanguage: null, settingValue: null, changed: false };
}

// Backlight device choice for the logind fallback, mirroring the
// settings-daemon preference order: raw, then platform, then
// firmware. devices: [{name, type, maxBrightness}]; returns the
// chosen device or null when none is usable.
function chooseBacklightDevice(devices) {
    const usable = (devices || []).filter(d =>
        d && typeof d.name === "string" && d.name &&
        typeof d.maxBrightness === "number" && d.maxBrightness > 0);
    if (!usable.length)
        return null;
    const rank = { raw: 0, platform: 1, firmware: 2 };
    usable.sort((a, b) =>
        ((rank[a.type] !== undefined ? rank[a.type] : 3) -
         (rank[b.type] !== undefined ? rank[b.type] : 3)) ||
        a.name.localeCompare(b.name));
    return usable[0];
}

function brightnessFraction(raw, maxBrightness) {
    if (typeof raw !== "number" || typeof maxBrightness !== "number" ||
        !isFinite(raw) || !(maxBrightness > 0))
        return null;
    return Math.max(0, Math.min(1, raw / maxBrightness));
}

// Slider fraction -> raw backlight value. Never returns 0 for a
// positive fraction on coarse devices (a black screen helps nobody);
// an explicit 0 stays 0.
function rawBrightness(fraction, maxBrightness) {
    if (typeof fraction !== "number" || !isFinite(fraction) ||
        typeof maxBrightness !== "number" || !(maxBrightness > 0))
        return null;
    const clamped = Math.max(0, Math.min(1, fraction));
    const raw = Math.round(clamped * maxBrightness);
    return clamped > 0 ? Math.max(1, raw) : 0;
}


// Slider value coalescer: a drag fires value-changed for every mouse
// motion event. Sending each one to the system (logind SetBrightness
// writes the backlight, Cvc push_volume talks to the mixer) floods
// the main loop and froze the whole desktop live (0.2.1). This
// coalescer sends at most one value per interval, keeps only the
// latest pending value, never has more than one call in flight, and
// guarantees the final value is sent once the drag settles.
// options: {intervalMs, send(value, done), schedule(delayMs, fn) -> id,
//           cancel(id), now() -> ms, watchdogMs, onWatchdog()}
// send must call done() exactly once, synchronously or later. If it
// never does (a lost D-Bus callback), the watchdog releases the
// in-flight slot after watchdogMs so later values are not stuck
// forever; a late done() is ignored.
function createValueCoalescer(options) {
    const intervalMs = Math.max(0, options.intervalMs || 0);
    const watchdogMs = typeof options.watchdogMs === "number" &&
        options.watchdogMs > 0 ? options.watchdogMs : 5000;
    let pending = null;
    let hasPending = false;
    let inFlight = false;
    let timerId = null;
    let watchdogTimerId = null;
    let lastSentAt = null;
    let destroyed = false;

    function clearTimer() {
        if (timerId !== null) {
            options.cancel(timerId);
            timerId = null;
        }
    }

    function sendNow() {
        if (destroyed || inFlight || !hasPending)
            return;
        const value = pending;
        pending = null;
        hasPending = false;
        inFlight = true;
        lastSentAt = options.now();
        let doneCalled = false;
        let watchdogId = null;
        const done = () => {
            if (doneCalled)
                return;
            doneCalled = true;
            if (watchdogId !== null) {
                options.cancel(watchdogId);
                watchdogId = null;
                watchdogTimerId = null;
            }
            inFlight = false;
            if (!destroyed && hasPending)
                scheduleOrSend();
        };
        watchdogId = options.schedule(watchdogMs, () => {
            watchdogId = null;
            watchdogTimerId = null;
            if (doneCalled || destroyed)
                return;
            // The send callback never arrived: release the slot and
            // let the caller re-read the real value where it can.
            doneCalled = true;
            inFlight = false;
            if (options.onWatchdog) {
                try { options.onWatchdog(); } catch (e) { /* ignore */ }
            }
            if (hasPending)
                scheduleOrSend();
        });
        watchdogTimerId = watchdogId;
        try {
            options.send(value, done);
        } catch (e) {
            done();
        }
    }

    function scheduleOrSend() {
        if (destroyed || inFlight || timerId !== null || !hasPending)
            return;
        const now = options.now();
        const delay = lastSentAt === null ? 0 :
            Math.max(0, intervalMs - (now - lastSentAt));
        if (delay <= 0) {
            sendNow();
            return;
        }
        timerId = options.schedule(delay, () => {
            timerId = null;
            sendNow();
        });
    }

    return {
        offer(value) {
            if (destroyed)
                return;
            pending = value;
            hasPending = true;
            scheduleOrSend();
        },
        // Send the pending value immediately (drag end / teardown of
        // the gesture), unless a call is already in flight; then the
        // completion handler sends it.
        flush() {
            if (destroyed || inFlight || !hasPending)
                return;
            clearTimer();
            sendNow();
        },
        destroy() {
            destroyed = true;
            clearTimer();
            if (watchdogTimerId !== null) {
                options.cancel(watchdogTimerId);
                watchdogTimerId = null;
            }
            pending = null;
            hasPending = false;
        },
        get pending() { return hasPending; },
        get inFlight() { return inFlight; }
    };
}


// "22:00"-"07:00" -> "22–07" when both ends are whole hours, so
// the DND tile subtitle fits next to the history note; otherwise
// the full range. Invalid input returns the joined raw strings.
function shortTimeRange(start, end) {
    const s = parseTimeHHMM(start);
    const e = parseTimeHHMM(end);
    if (s === null || e === null)
        return String(start || "") + "–" + String(end || "");
    if (s % 60 === 0 && e % 60 === 0)
        return Math.floor(s / 60) + "–" + Math.floor(e / 60);
    return formatTimeHHMM(s) + "–" + formatTimeHHMM(e);
}

// Panel/group counts cap at "99+" so a large unread count cannot
// widen the panel applet or the group header.
function formatCount(count) {
    const n = typeof count === "number" && isFinite(count)
        ? Math.max(0, Math.floor(count)) : 0;
    return n > 99 ? "99+" : String(n);
}

// DND tile click decision. Turning off clears manual AND timed DND
// (0.2.6 turned a timed DND into a manual one instead of switching
// it off). When the schedule alone keeps DND on, the state does not
// change and feedback tells the caller to say so; the same feedback
// applies when manual/timed is cleared but the schedule maintains
// DND, so the click never looks ignored.
// config: {manual, until, schedule}; returns {manual, until, feedback}
function dndToggle(config, now) {
    const state = dndState(config, now);
    if (!state.active)
        return { manual: true, until: null, feedback: null };
    if (config.manual || (config.until && now < config.until)) {
        const scheduleKeeps = isScheduleActive(config.schedule, new Date(now));
        return { manual: false, until: null,
            feedback: scheduleKeeps ? "schedule" : null };
    }
    return { manual: !!config.manual, until: config.until || null,
        feedback: "schedule" };
}

// Why an enabled schedule can never activate, or null when usable.
// Settings-window edits bypass the panel editor's validation, so an
// invalid range or empty day list must be shown, not silently dead.
function scheduleProblem(schedule) {
    if (!schedule || !schedule.enabled)
        return null;
    if (!isValidScheduleRange(schedule.start, schedule.end))
        return "time";
    if (parseDays(schedule.days).length === 0)
        return "days";
    return null;
}

// Delete only the given entry ids (the visible/filtered subset);
// searching must never turn "clear" into "delete everything".
function removeEntriesByIds(entries, ids) {
    if (!Array.isArray(entries))
        return [];
    const drop = new Set(ids || []);
    return entries.filter(e => !drop.has(e.id));
}

// What to do with an incoming notification object that may have
// been seen before: "update" its history entry, "tombstone" when
// the entry was deleted/pruned meanwhile (a replaces-id update of
// a deleted notification must not resurrect it, and must not add a
// second seen record), or "new" when never seen.
function seenNotificationAction(seen, notification, entries) {
    const record = (seen || []).find(s => s && s.notification === notification);
    if (!record)
        return { action: "new", entryId: null };
    const exists = (entries || []).some(e => e && e.id === record.entryId);
    return { action: exists ? "update" : "tombstone", entryId: record.entryId };
}

// Banner queue poll backoff: delays before giving up on a banner
// that is neither shown nor queued (it may appear a tick later).
// Returns null when retries are exhausted.
var BANNER_POLL_DELAYS_MS = [250, 500, 1000, 2000, 4000];
function bannerPollDelayMs(attempt) {
    return attempt >= 0 && attempt < BANNER_POLL_DELAYS_MS.length
        ? BANNER_POLL_DELAYS_MS[attempt] : null;
}

// Brightness slider floor: never let a drag take the screen fully
// dark (2% minimum on the UI path; reading a real 0% is untouched).
var MIN_BRIGHTNESS_FRACTION = 0.02;
function clampBrightnessFraction(value) {
    if (typeof value !== "number" || !isFinite(value))
        return MIN_BRIGHTNESS_FRACTION;
    return Math.max(MIN_BRIGHTNESS_FRACTION, Math.min(1, value));
}

// Panel height budget, measured on the live 0.3.1 panel
// (1920x1080 screenshot, editor open, empty history): tile rows
// 3 x 63, DND row 28, critical row 30, editor 190, slider card 96,
// search 34, legend 20, root spacing 9 x 10, root padding 24 =
// 701px of non-list chrome; closed chrome is 501px. The old model
// (470 + 175) underestimated chrome by 56px and assumed a 40px
// panel, so at 1080p with a 50px panel the menu top and the first
// tile row were clipped off screen. Constants below round the
// measured chrome up; the menu actor padding and box border
// (6 + 1 each side) and a safety margin are charged separately.
// The list height is fixed for a given state, so the panel does
// not wander while searching, and empty and full history take the
// same height because the list scrolls inside its fixed box.
// On short screens the layout compacts (tighter spacing/padding,
// modelled saving below), and on very short screens with the
// editor open the search/legend/list rows, then the slider card,
// give way so tiles and editor are never clipped.
var PANEL_CHROME_CLOSED = 505;
var PANEL_CHROME_EDITOR = 205;
var PANEL_MENU_CHROME = 14;
var PANEL_SAFETY = 16;
var PANEL_COMPACT_SAVING = 96;
var PANEL_HIDE_HISTORY_SAVING = 112;
var PANEL_HIDE_SLIDERS_SAVING = 80;
var LIST_MIN_HEIGHT = 36;
var LIST_MAX_HEIGHT = 380;
function panelLayout(monitorHeight, editorOpen, panelHeight) {
    const monitor = typeof monitorHeight === "number" && monitorHeight > 0
        ? monitorHeight : 1080;
    const panel = typeof panelHeight === "number" && panelHeight > 0
        ? panelHeight : 40;
    const budget = monitor - panel - PANEL_MENU_CHROME - PANEL_SAFETY;
    let chrome = PANEL_CHROME_CLOSED + (editorOpen ? PANEL_CHROME_EDITOR : 0);
    let list = budget - chrome;
    if (list >= 220)
        return { listHeight: Math.min(LIST_MAX_HEIGHT, list),
            compact: false, hideHistory: false, hideSliders: false,
            chrome: chrome, budget: budget };
    chrome -= PANEL_COMPACT_SAVING;
    list = budget - chrome;
    if (list >= LIST_MIN_HEIGHT)
        return { listHeight: Math.min(LIST_MAX_HEIGHT, list),
            compact: true, hideHistory: false, hideSliders: false,
            chrome: chrome, budget: budget };
    chrome -= PANEL_HIDE_HISTORY_SAVING;
    if (budget >= chrome)
        return { listHeight: 0, compact: true, hideHistory: true,
            hideSliders: false, chrome: chrome, budget: budget };
    chrome -= PANEL_HIDE_SLIDERS_SAVING;
    return { listHeight: 0, compact: true, hideHistory: true,
        hideSliders: true, chrome: chrome, budget: budget };
}
function listHeight(monitorHeight, editorOpen, panelHeight) {
    return panelLayout(monitorHeight, editorOpen, panelHeight).listHeight;
}

// Validate and sanitise persisted state. Anything malformed is
// dropped or repaired field by field; a corrupt file starts empty
// instead of breaking the applet. Future entry timestamps clamp to
// now, an absurd dndUntil is discarded.
function sanitizeState(parsed, now) {
    const empty = { entries: [], quietApps: [], language: null,
        dndManual: false, dndUntil: null, dndUntilKind: null,
        airplaneSaved: null };
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        return empty;
    const at = typeof now === "number" && isFinite(now) ? now : Date.now();
    const entries = [];
    if (Array.isArray(parsed.entries)) {
        const seenIds = new Set();
        for (const raw of parsed.entries) {
            if (!raw || typeof raw !== "object" || Array.isArray(raw))
                continue;
            if (typeof raw.time !== "number" || !isFinite(raw.time) ||
                raw.time <= 0)
                continue;
            const appName = truncate(stripMarkup(
                typeof raw.appName === "string" ? raw.appName : ""), 80) || "?";
            const appId = typeof raw.appId === "string" && raw.appId
                ? raw.appId.slice(0, 200) : null;
            let id = typeof raw.id === "string" && raw.id
                ? raw.id.slice(0, 100) : null;
            if (!id || seenIds.has(id))
                id = "restored-" + entries.length + "-" + Math.floor(raw.time);
            seenIds.add(id);
            entries.push({
                id: id,
                appKey: typeof raw.appKey === "string" && raw.appKey
                    ? raw.appKey.slice(0, 200) : appKey(appId, appName),
                appId: appId,
                appName: appName,
                title: sanitizeTitle(typeof raw.title === "string" ? raw.title : ""),
                body: sanitizeBody(typeof raw.body === "string" ? raw.body : ""),
                urgency: typeof raw.urgency === "number" && isFinite(raw.urgency)
                    ? Math.max(0, Math.min(3, Math.round(raw.urgency))) : 1,
                time: Math.min(raw.time, at),
                read: raw.read === true,
                suppressed: raw.suppressed === true,
                count: typeof raw.count === "number" && isFinite(raw.count)
                    ? Math.max(1, Math.min(9999, Math.floor(raw.count))) : 1
            });
            if (entries.length >= MAX_ENTRIES)
                break;
        }
    }
    const quietApps = [];
    if (Array.isArray(parsed.quietApps)) {
        for (const key of parsed.quietApps) {
            if (typeof key === "string" && key && key.length <= 200 &&
                !quietApps.includes(key))
                quietApps.push(key);
            if (quietApps.length >= 200)
                break;
        }
    }
    let dndUntil = null;
    if (typeof parsed.dndUntil === "number" && isFinite(parsed.dndUntil) &&
        parsed.dndUntil > at && parsed.dndUntil <= at + 7 * 24 * 60 * 60 * 1000)
        dndUntil = parsed.dndUntil;
    let airplaneSaved = null;
    if (parsed.airplaneSaved && typeof parsed.airplaneSaved === "object" &&
        !Array.isArray(parsed.airplaneSaved))
        airplaneSaved = { wifi: radioState(parsed.airplaneSaved.wifi),
            bluetooth: radioState(parsed.airplaneSaved.bluetooth) };
    return {
        entries: entries,
        quietApps: quietApps,
        language: parsed.language === "hu" || parsed.language === "en"
            ? parsed.language : null,
        dndManual: parsed.dndManual === true,
        dndUntil: dndUntil,
        dndUntilKind: dndUntil &&
            (parsed.dndUntilKind === "hour" || parsed.dndUntilKind === "tonight")
            ? parsed.dndUntilKind : null,
        airplaneSaved: airplaneSaved
    };
}


var Logic = {
    MAX_TITLE_LENGTH, MAX_BODY_LENGTH, MAX_ENTRIES, URGENCY_CRITICAL,
    stripMarkup, truncate, sanitizeTitle, sanitizeBody,
    appSettingsId, appKey, makeEntry, mergeDuplicateNotification,
    DUPLICATE_MERGE_WINDOW_MS, pruneEntries,
    normalizeForSearch, searchEntries, groupEntries, unreadCount,
    removeEntry, removeGroup, markAllRead,
    parseTimeHHMM, formatTimeHHMM, normalizeTimeInput, stepTimeHHMM,
    isValidScheduleRange, isOvernightRange, toggleDay, formatDays,
    parseDays, isoWeekday, isScheduleActive,
    dndState, msUntilDndChange, endOfToday,
    airplaneToggle, isAirplaneOn, clearStaleAirplaneSaved, shouldSuppress,
    formatDecimalHour, nightLightInfo, sliderRowState,
    criticalBannerTimeoutMs, bannerTimeoutMs,
    escapeMarkup, entryCardMarkup, MAX_CARD_BODY_LENGTH,
    MAX_CARD_TITLE_LENGTH, MAX_CARD_BODY_LINES,
    formatCount, shortTimeRange, dndToggle, scheduleProblem, removeEntriesByIds,
    seenNotificationAction, bannerPollDelayMs, BANNER_POLL_DELAYS_MS,
    clampBrightnessFraction, MIN_BRIGHTNESS_FRACTION,
    listHeight, panelLayout, PANEL_CHROME_CLOSED, PANEL_CHROME_EDITOR,
    PANEL_MENU_CHROME, PANEL_SAFETY, PANEL_COMPACT_SAVING,
    PANEL_HIDE_HISTORY_SAVING, PANEL_HIDE_SLIDERS_SAVING,
    LIST_MIN_HEIGHT, LIST_MAX_HEIGHT, sanitizeState,
    resolveLanguage, reconcileLanguage, chooseBacklightDevice,
    brightnessFraction, rawBrightness,
    createValueCoalescer
};

if (typeof module !== "undefined" && module.exports)
    module.exports = Logic;
