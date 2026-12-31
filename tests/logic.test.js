// ZsCenter pure-logic tests. Run: node tests/logic.test.js
"use strict";
const assert = require("assert");
const L = require("../zscenter@zstari/zscenterLogic.js");

let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); passed++; console.log("ok - " + name); }
    catch (e) { failed++; console.log("FAIL - " + name + ": " + e.message); }
}

const DAY = 24 * 60 * 60 * 1000;
const now = new Date(2026, 11, 30, 14, 0, 0).getTime(); // Wed 2026-12-30 14:00 local

test("stripMarkup removes tags and unescapes entities", () => {
    assert.strictEqual(L.stripMarkup("<b>Szia</b> &amp; &lt;világ&gt;"), "Szia & <világ>");
    assert.strictEqual(L.stripMarkup(null), "");
    assert.strictEqual(L.stripMarkup(42), "");
});

test("title/body truncation limits", () => {
    assert.ok(L.sanitizeTitle("x".repeat(500)).length <= L.MAX_TITLE_LENGTH);
    assert.ok(L.sanitizeBody("y".repeat(5000)).length <= L.MAX_BODY_LENGTH);
});

test("appSettingsId matches Cinnamon sanitisation", () => {
    assert.strictEqual(L.appSettingsId("org.mozilla.firefox.desktop"), "org-mozilla-firefox");
    assert.strictEqual(L.appSettingsId("com.brave.Browser:flatpak"), "com-brave-browser");
    assert.strictEqual(L.appSettingsId(""), null);
    assert.strictEqual(L.appSettingsId(null), null);
});

test("makeEntry sanitises and defaults", () => {
    const e = L.makeEntry({ appName: "Tether", title: "<b>Üzenet</b>", body: "szöveg" }, now);
    assert.strictEqual(e.title, "Üzenet");
    assert.strictEqual(e.appKey, "name:tether");
    assert.strictEqual(e.read, false);
    assert.strictEqual(e.time, now);
});

test("pruneEntries keeps 3 days, drops older, sorts newest first", () => {
    const entries = [
        L.makeEntry({ appName: "A", title: "old" }, now - 4 * DAY),
        L.makeEntry({ appName: "A", title: "new" }, now - 1000),
        L.makeEntry({ appName: "A", title: "edge" }, now - 3 * DAY + 1000)
    ];
    const kept = L.pruneEntries(entries, now, 3, now);
    assert.deepStrictEqual(kept.map(e => e.title), ["new", "edge"]);
});

test("pruneEntries retention 0 keeps only this session", () => {
    const entries = [
        L.makeEntry({ appName: "A", title: "before" }, now - 10000),
        L.makeEntry({ appName: "A", title: "after" }, now - 1000)
    ];
    const kept = L.pruneEntries(entries, now, 0, now - 5000);
    assert.deepStrictEqual(kept.map(e => e.title), ["after"]);
});

test("search is accent-insensitive across app/title/body", () => {
    const entries = [
        L.makeEntry({ appName: "Levelező", title: "Számla érkezett", body: "" }, now),
        L.makeEntry({ appName: "Chat", title: "Szia", body: "találkozunk ősszel" }, now)
    ];
    assert.strictEqual(L.searchEntries(entries, "szamla").length, 1);
    assert.strictEqual(L.searchEntries(entries, "OSSZEL").length, 1);
    assert.strictEqual(L.searchEntries(entries, "levelezo").length, 1);
    assert.strictEqual(L.searchEntries(entries, "").length, 2);
    assert.strictEqual(L.searchEntries(entries, "nincsilyen").length, 0);
});

test("grouping by app, unread counts, newest group first", () => {
    const entries = [
        L.makeEntry({ appName: "Chat", title: "1" }, now - 3000),
        L.makeEntry({ appName: "Mail", title: "2" }, now - 2000),
        L.makeEntry({ appName: "Chat", title: "3" }, now - 1000)
    ];
    entries[1].read = true;
    const groups = L.groupEntries(entries);
    assert.strictEqual(groups.length, 2);
    assert.strictEqual(groups[0].appName, "Chat");
    assert.strictEqual(groups[0].entries.length, 2);
    assert.strictEqual(groups[0].unread, 2);
    assert.strictEqual(L.unreadCount(entries), 2);
    L.markAllRead(entries);
    assert.strictEqual(L.unreadCount(entries), 0);
});

test("removeEntry and removeGroup", () => {
    const a = L.makeEntry({ appName: "Chat", title: "1" }, now);
    const b = L.makeEntry({ appName: "Mail", title: "2" }, now);
    assert.strictEqual(L.removeEntry([a, b], a.id).length, 1);
    assert.strictEqual(L.removeGroup([a, b], a.appKey).length, 1);
});

test("parseTimeHHMM and parseDays validation", () => {
    assert.strictEqual(L.parseTimeHHMM("22:00"), 1320);
    assert.strictEqual(L.parseTimeHHMM("7:05"), 425);
    assert.strictEqual(L.parseTimeHHMM("24:00"), null);
    assert.strictEqual(L.parseTimeHHMM("este"), null);
    assert.deepStrictEqual(L.parseDays("1,2,3,4,5"), [1, 2, 3, 4, 5]);
    assert.deepStrictEqual(L.parseDays("0,8,x,7"), [7]);
});

test("schedule same-day range", () => {
    const s = { enabled: true, start: "09:00", end: "17:00", days: [3] }; // Wed
    assert.strictEqual(L.isScheduleActive(s, new Date(2026, 11, 30, 10, 0)), true);
    assert.strictEqual(L.isScheduleActive(s, new Date(2026, 11, 30, 18, 0)), false);
    assert.strictEqual(L.isScheduleActive(s, new Date(2026, 11, 31, 10, 0)), false); // Thu
});

test("schedule overnight belongs to start day", () => {
    // 2026-12-30 is Wednesday, 2027-01-01 is Friday, 2027-01-02 Saturday.
    const s = { enabled: true, start: "22:00", end: "07:00", days: [5] }; // Fri nights
    assert.strictEqual(L.isScheduleActive(s, new Date(2027, 0, 1, 23, 0)), true);
    assert.strictEqual(L.isScheduleActive(s, new Date(2027, 0, 2, 3, 0)), true);  // Sat dawn, Fri start
    assert.strictEqual(L.isScheduleActive(s, new Date(2027, 0, 2, 23, 0)), false); // Sat night not listed
    assert.strictEqual(L.isScheduleActive(s, new Date(2027, 0, 1, 3, 0)), false);  // Fri dawn = Thu start
    assert.strictEqual(L.isScheduleActive(s, new Date(2027, 0, 1, 12, 0)), false);
});

test("schedule disabled or invalid is inactive", () => {
    assert.strictEqual(L.isScheduleActive({ enabled: false, start: "22:00", end: "07:00", days: [1] },
        new Date(2026, 11, 28, 23, 0)), false);
    assert.strictEqual(L.isScheduleActive({ enabled: true, start: "x", end: "07:00", days: [1] },
        new Date(2026, 11, 28, 23, 0)), false);
    assert.strictEqual(L.isScheduleActive(null, new Date()), false);
});

test("dndState manual/until/schedule precedence", () => {
    const off = { manual: false, until: null, schedule: null };
    assert.strictEqual(L.dndState(off, now).active, false);
    assert.strictEqual(L.dndState({ manual: true, until: null, schedule: null }, now).reason, "manual");
    assert.strictEqual(L.dndState({ manual: false, until: now + 3600000, schedule: null }, now).reason, "until");
    assert.strictEqual(L.dndState({ manual: false, until: now - 1, schedule: null }, now).active, false);
});

test("msUntilDndChange finds schedule start and until expiry", () => {
    const s = { enabled: true, start: "22:00", end: "07:00", days: [1, 2, 3, 4, 5, 6, 7] };
    const ms = L.msUntilDndChange({ manual: false, until: null, schedule: s }, now); // Wed 14:00 -> 22:00
    assert.strictEqual(ms, 8 * 60 * 60 * 1000);
    const ms2 = L.msUntilDndChange({ manual: false, until: now + 3600000, schedule: null }, now);
    assert.strictEqual(ms2, 3600000);
    assert.strictEqual(L.msUntilDndChange({ manual: true, until: null, schedule: null }, now), null);
});

test("endOfToday is tonight 23:59", () => {
    const e = new Date(L.endOfToday(now));
    assert.strictEqual(e.getHours(), 23);
    assert.strictEqual(e.getDate(), 30);
});

test("airplane mode saves and restores previous states", () => {
    let r = L.airplaneToggle({ wifi: true, bluetooth: false }, null);
    assert.strictEqual(r.airplane, true);
    assert.deepStrictEqual(r.set, { wifi: false, bluetooth: false });
    assert.deepStrictEqual(r.save, { wifi: true, bluetooth: false });
    r = L.airplaneToggle({ wifi: false, bluetooth: false }, r.save);
    assert.strictEqual(r.airplane, false);
    assert.deepStrictEqual(r.set, { wifi: true, bluetooth: false }); // BT stays off, as before
    assert.strictEqual(r.save, null);
});

test("airplane not considered on without saved state", () => {
    assert.strictEqual(L.isAirplaneOn({ wifi: false, bluetooth: false }, null), false);
    assert.strictEqual(L.isAirplaneOn({ wifi: false, bluetooth: false }, { wifi: true, bluetooth: true }), true);
    assert.strictEqual(L.isAirplaneOn({ wifi: true, bluetooth: false }, { wifi: true, bluetooth: true }), false);
});

test("shouldSuppress: DND, quiet app, critical bypass", () => {
    const base = { dndActive: false, quietApps: [], appKey: "name:chat", urgency: 1, criticalBypassesDnd: true };
    assert.strictEqual(L.shouldSuppress(base), false);
    assert.strictEqual(L.shouldSuppress({ ...base, dndActive: true }), true);
    assert.strictEqual(L.shouldSuppress({ ...base, quietApps: ["name:chat"] }), true);
    assert.strictEqual(L.shouldSuppress({ ...base, dndActive: true, urgency: 3 }), false);
    assert.strictEqual(L.shouldSuppress({ ...base, dndActive: true, urgency: 3, criticalBypassesDnd: false }), true);
    // Critical bypass is for DND only; an explicitly quiet app stays quiet.
    assert.strictEqual(L.shouldSuppress({ ...base, quietApps: ["name:chat"], urgency: 3 }), true);
    assert.strictEqual(L.shouldSuppress({ ...base, dndActive: true, quietApps: ["name:chat"], urgency: 3 }), true);
    // Critical without DND is never suppressed.
    assert.strictEqual(L.shouldSuppress({ ...base, urgency: 3, criticalBypassesDnd: false }), false);
});

test("formatTimeHHMM pads and wraps around midnight", () => {
    assert.strictEqual(L.formatTimeHHMM(0), "00:00");
    assert.strictEqual(L.formatTimeHHMM(425), "07:05");
    assert.strictEqual(L.formatTimeHHMM(1320), "22:00");
    assert.strictEqual(L.formatTimeHHMM(1440), "00:00");
    assert.strictEqual(L.formatTimeHHMM(-15), "23:45");
    assert.strictEqual(L.formatTimeHHMM("22:00"), null);
    assert.strictEqual(L.formatTimeHHMM(NaN), null);
});

test("normalizeTimeInput accepts H:MM, rejects invalid input", () => {
    assert.strictEqual(L.normalizeTimeInput("7:05"), "07:05");
    assert.strictEqual(L.normalizeTimeInput("22:00"), "22:00");
    assert.strictEqual(L.normalizeTimeInput(" 23:59 "), "23:59");
    assert.strictEqual(L.normalizeTimeInput("24:00"), null);
    assert.strictEqual(L.normalizeTimeInput("22:60"), null);
    assert.strictEqual(L.normalizeTimeInput("22"), null);
    assert.strictEqual(L.normalizeTimeInput(""), null);
    assert.strictEqual(L.normalizeTimeInput(null), null);
});

test("stepTimeHHMM steps by 15 minutes and wraps", () => {
    assert.strictEqual(L.stepTimeHHMM("22:00", 15), "22:15");
    assert.strictEqual(L.stepTimeHHMM("22:00", -15), "21:45");
    assert.strictEqual(L.stepTimeHHMM("23:45", 15), "00:00");
    assert.strictEqual(L.stepTimeHHMM("00:00", -15), "23:45");
    assert.strictEqual(L.stepTimeHHMM("x", 15), null);
});

test("schedule range validation and overnight detection", () => {
    assert.strictEqual(L.isValidScheduleRange("22:00", "07:00"), true);
    assert.strictEqual(L.isValidScheduleRange("09:00", "17:00"), true);
    assert.strictEqual(L.isValidScheduleRange("22:00", "22:00"), false);
    assert.strictEqual(L.isValidScheduleRange("x", "07:00"), false);
    assert.strictEqual(L.isOvernightRange("22:00", "07:00"), true);
    assert.strictEqual(L.isOvernightRange("09:00", "17:00"), false);
    assert.strictEqual(L.isOvernightRange("x", "07:00"), false);
});

test("toggleDay adds, removes, sorts; formatDays round-trips", () => {
    assert.deepStrictEqual(L.toggleDay([1, 2, 3, 4, 5], 6), [1, 2, 3, 4, 5, 6]);
    assert.deepStrictEqual(L.toggleDay([1, 2, 3, 4, 5], 3), [1, 2, 4, 5]);
    assert.deepStrictEqual(L.toggleDay("1,3,5", 2), [1, 2, 3, 5]);
    assert.deepStrictEqual(L.toggleDay([1], 9), [1]);
    assert.deepStrictEqual(L.toggleDay([1], 1), []);
    assert.strictEqual(L.formatDays([5, 1, 3]), "1,3,5");
    assert.deepStrictEqual(L.parseDays(L.formatDays([7, 1])), [1, 7]);
});

test("editor flow: stepped overnight schedule stays active correctly", () => {
    // Simulate the panel editor: start 21:45 -> +15 -> 22:00, Fri only.
    const start = L.stepTimeHHMM("21:45", 15);
    const days = L.toggleDay([6, 7], 5); // weekend -> Fri+weekend
    const s = { enabled: true, start, end: "07:00", days: L.parseDays(L.formatDays(days)) };
    assert.strictEqual(L.isScheduleActive(s, new Date(2027, 0, 1, 23, 0)), true);   // Fri night
    assert.strictEqual(L.isScheduleActive(s, new Date(2027, 0, 2, 3, 0)), true);    // Sat dawn
    assert.strictEqual(L.isScheduleActive(s, new Date(2026, 11, 30, 23, 0)), false); // Wed not listed
});


test("night light subtitle state: off, automatic, manual window", () => {
    assert.deepStrictEqual(L.nightLightInfo(null),
        { kind: "off", from: null, to: null });
    assert.deepStrictEqual(L.nightLightInfo({ enabled: false, scheduleAutomatic: true }),
        { kind: "off", from: null, to: null });
    assert.deepStrictEqual(L.nightLightInfo({ enabled: true, scheduleAutomatic: true }),
        { kind: "auto", from: null, to: null });
    assert.deepStrictEqual(L.nightLightInfo({
        enabled: true, scheduleAutomatic: false, scheduleFrom: 22.5, scheduleTo: 7
    }), { kind: "manual", from: "22:30", to: "07:00" });
    // Broken schedule values fall back to automatic wording, never crash.
    assert.strictEqual(L.nightLightInfo({
        enabled: true, scheduleAutomatic: false, scheduleFrom: "x", scheduleTo: null
    }).kind, "auto");
    assert.strictEqual(L.formatDecimalHour(0), "00:00");
    assert.strictEqual(L.formatDecimalHour(23.75), "23:45");
    assert.strictEqual(L.formatDecimalHour(24), "00:00");
    assert.strictEqual(L.formatDecimalHour(25), null);
    assert.strictEqual(L.formatDecimalHour(-1), null);
});

test("slider rows: unavailable control shows greyed row, never vanishes", () => {
    assert.deepStrictEqual(L.sliderRowState(true, true),
        { volume: "slider", brightness: "slider" });
    assert.deepStrictEqual(L.sliderRowState(true, false),
        { volume: "slider", brightness: "unavailable" });
    assert.deepStrictEqual(L.sliderRowState(false, false),
        { volume: "unavailable", brightness: "unavailable" });
});

test("critical banner auto-hide: only critical, only when enabled", () => {
    const base = { enabled: true, seconds: 30, urgency: 3, suppressed: false };
    assert.strictEqual(L.criticalBannerTimeoutMs(base), 30000);
    assert.strictEqual(L.criticalBannerTimeoutMs({ ...base, urgency: 2 }), null);
    assert.strictEqual(L.criticalBannerTimeoutMs({ ...base, urgency: 1 }), null);
    assert.strictEqual(L.criticalBannerTimeoutMs({ ...base, urgency: 0 }), null);
    assert.strictEqual(L.criticalBannerTimeoutMs({ ...base, enabled: false }), null);
    assert.strictEqual(L.criticalBannerTimeoutMs({ ...base, suppressed: true }), null);
    assert.strictEqual(L.criticalBannerTimeoutMs(null), null);
    // Duration clamps to the settings range; invalid falls back to 30 s.
    assert.strictEqual(L.criticalBannerTimeoutMs({ ...base, seconds: 1 }), 5000);
    assert.strictEqual(L.criticalBannerTimeoutMs({ ...base, seconds: 9999 }), 300000);
    assert.strictEqual(L.criticalBannerTimeoutMs({ ...base, seconds: "x" }), 30000);
    assert.strictEqual(L.criticalBannerTimeoutMs({ ...base, seconds: 45 }), 45000);
});

test("banner timeout: 0 is system default, critical untouched", () => {
    const base = { seconds: 10, urgency: 1, suppressed: false };
    assert.strictEqual(L.bannerTimeoutMs(base), 10000);
    assert.strictEqual(L.bannerTimeoutMs({ ...base, urgency: 0 }), 10000);
    assert.strictEqual(L.bannerTimeoutMs({ ...base, urgency: 2 }), 10000);
    assert.strictEqual(L.bannerTimeoutMs({ ...base, urgency: 3 }), null);
    assert.strictEqual(L.bannerTimeoutMs({ ...base, seconds: 0 }), null);
    assert.strictEqual(L.bannerTimeoutMs({ ...base, seconds: -5 }), null);
    assert.strictEqual(L.bannerTimeoutMs({ ...base, seconds: "x" }), null);
    assert.strictEqual(L.bannerTimeoutMs({ ...base, suppressed: true }), null);
    assert.strictEqual(L.bannerTimeoutMs(null), null);
    // Positive values clamp to the settings range 2..60 s.
    assert.strictEqual(L.bannerTimeoutMs({ ...base, seconds: 1 }), 2000);
    assert.strictEqual(L.bannerTimeoutMs({ ...base, seconds: 2 }), 2000);
    assert.strictEqual(L.bannerTimeoutMs({ ...base, seconds: 60 }), 60000);
    assert.strictEqual(L.bannerTimeoutMs({ ...base, seconds: 9999 }), 60000);
});

test("entry card markup: one label, escaped, bounded body", () => {
    const e = L.makeEntry({ appName: "Chat", title: "Szia <b>", body: "a & b " + "x".repeat(500) }, now);
    const markup = L.entryCardMarkup(e, "30 Dec, 15:16 · silenced");
    assert.ok(markup.startsWith("<b>● Szia</b>\n")); // title markup stripped at record time
    assert.ok(markup.includes("a &amp; b"));
    assert.ok(markup.includes("…"));
    assert.ok(markup.endsWith("30 Dec, 15:16 · silenced</span>"));
    assert.strictEqual(markup.split("\n").length, 3);
    const noBody = L.entryCardMarkup({ title: "T", body: "", read: true }, "meta");
    assert.strictEqual(noBody.split("\n").length, 2);
    assert.ok(!noBody.includes("●"));
    assert.strictEqual(L.escapeMarkup("<a & b>"), "&lt;a &amp; b&gt;");
});

test("resolveLanguage: explicit setting wins, auto follows system", () => {
    assert.strictEqual(L.resolveLanguage("hu", ["en_US.UTF-8"]), "hu");
    assert.strictEqual(L.resolveLanguage("en", ["hu_HU.UTF-8"]), "en");
    assert.strictEqual(L.resolveLanguage("auto", ["hu_HU.UTF-8", "hu"]), "hu");
    assert.strictEqual(L.resolveLanguage("auto", ["en_US.UTF-8"]), "en");
    assert.strictEqual(L.resolveLanguage("auto", []), "en");
    assert.strictEqual(L.resolveLanguage(null, null), "en");
    assert.strictEqual(L.resolveLanguage("auto", ["de_DE", "hu"]), "hu");
    // Saved explicit choice beats Auto (settings reset on upgrade),
    // but a live explicit setting still wins over the saved one.
    assert.strictEqual(L.resolveLanguage("auto", ["en_US.UTF-8"], "hu"), "hu");
    assert.strictEqual(L.resolveLanguage("auto", ["hu_HU.UTF-8"], "en"), "en");
    assert.strictEqual(L.resolveLanguage("en", ["hu_HU.UTF-8"], "hu"), "en");
    assert.strictEqual(L.resolveLanguage("auto", ["en_US.UTF-8"], "de"), "en");
    assert.strictEqual(L.resolveLanguage("auto", ["en_US.UTF-8"], null), "en");
});

test("reconcileLanguage: either store re-seeds the other", () => {
    // Choice only in settings (applet was not running): seed state.
    assert.deepStrictEqual(L.reconcileLanguage("hu", null),
        { savedLanguage: "hu", settingValue: null, changed: true });
    // Choice only in state (settings reset to auto): write it back.
    assert.deepStrictEqual(L.reconcileLanguage("auto", "hu"),
        { savedLanguage: "hu", settingValue: "hu", changed: false });
    // Explicit setting wins over a different saved choice.
    assert.deepStrictEqual(L.reconcileLanguage("en", "hu"),
        { savedLanguage: "en", settingValue: null, changed: true });
    // Already in sync, and no choice anywhere.
    assert.deepStrictEqual(L.reconcileLanguage("hu", "hu"),
        { savedLanguage: "hu", settingValue: null, changed: false });
    assert.deepStrictEqual(L.reconcileLanguage("auto", null),
        { savedLanguage: null, settingValue: null, changed: false });
    assert.deepStrictEqual(L.reconcileLanguage(null, "de"),
        { savedLanguage: null, settingValue: null, changed: false });
});

test("backlight choice prefers raw over platform over firmware", () => {
    const devices = [
        { name: "acpi_video0", type: "firmware", maxBrightness: 10 },
        { name: "intel_backlight", type: "raw", maxBrightness: 96000 },
        { name: "vendor", type: "platform", maxBrightness: 100 }
    ];
    assert.strictEqual(L.chooseBacklightDevice(devices).name, "intel_backlight");
    assert.strictEqual(L.chooseBacklightDevice(devices.slice(0, 1)).name, "acpi_video0");
    assert.strictEqual(L.chooseBacklightDevice([]), null);
    assert.strictEqual(L.chooseBacklightDevice([{ name: "x", type: "raw", maxBrightness: 0 }]), null);
    assert.strictEqual(L.chooseBacklightDevice(null), null);
});

test("brightness fraction and raw conversion", () => {
    assert.strictEqual(L.brightnessFraction(50, 100), 0.5);
    assert.strictEqual(L.brightnessFraction(200, 100), 1);
    assert.strictEqual(L.brightnessFraction("x", 100), null);
    assert.strictEqual(L.rawBrightness(0.5, 100), 50);
    assert.strictEqual(L.rawBrightness(0, 100), 0);
    assert.strictEqual(L.rawBrightness(0.01, 10), 1); // never black by rounding
    assert.strictEqual(L.rawBrightness(2, 100), 100);
    assert.strictEqual(L.rawBrightness("x", 100), null);
});



test("value coalescer throttles drag floods, latest value wins", () => {
    let clock = 0;
    const timers = new Map();
    let nextId = 1;
    const sent = [];
    const dones = [];
    const c = L.createValueCoalescer({
        intervalMs: 120,
        now: () => clock,
        schedule: (delay, fn) => { const id = nextId++; timers.set(id, { at: clock + delay, fn }); return id; },
        cancel: id => timers.delete(id),
        send: (value, done) => { sent.push(value); dones.push(done); }
    });
    const advance = ms => {
        clock += ms;
        for (const [id, t] of Array.from(timers)) {
            if (t.at <= clock) { timers.delete(id); t.fn(); }
        }
    };
    // First value goes out immediately; a flood during the call and
    // the interval collapses to the latest value only.
    c.offer(0.1);
    assert.deepStrictEqual(sent, [0.1]);
    for (let i = 2; i <= 50; i++)
        c.offer(i / 100);
    assert.deepStrictEqual(sent, [0.1]); // one in flight, nothing queued per event
    dones.shift()(); // call completes at t=0, interval not yet elapsed
    assert.deepStrictEqual(sent, [0.1]);
    advance(119);
    assert.deepStrictEqual(sent, [0.1]);
    advance(1); // t=120: latest (final) value is sent
    assert.deepStrictEqual(sent, [0.1, 0.5]);
    dones.shift()();
    // After the interval, a new value sends immediately again.
    clock += 200;
    c.offer(0.9);
    assert.deepStrictEqual(sent, [0.1, 0.5, 0.9]);
    dones.shift()();
    c.destroy();
});

test("value coalescer flush sends final value, destroy drops pending", () => {
    let clock = 0;
    const timers = new Map();
    let nextId = 1;
    const sent = [];
    const c = L.createValueCoalescer({
        intervalMs: 120,
        now: () => clock,
        schedule: (delay, fn) => { const id = nextId++; timers.set(id, fn); return id; },
        cancel: id => timers.delete(id),
        send: (value, done) => { sent.push(value); done(); }
    });
    c.offer(0.2); // sent now (synchronous done)
    clock += 10;
    c.offer(0.3); // inside interval: pending
    assert.deepStrictEqual(sent, [0.2]);
    c.flush(); // drag end: final value goes out immediately
    assert.deepStrictEqual(sent, [0.2, 0.3]);
    clock += 10;
    c.offer(0.4);
    c.destroy(); // pending dropped, timer cancelled
    assert.strictEqual(timers.size, 0);
    c.offer(0.5); // destroyed: ignored
    assert.deepStrictEqual(sent, [0.2, 0.3]);
});

test("value coalescer survives a throwing send", () => {
    const sent = [];
    const c = L.createValueCoalescer({
        intervalMs: 0,
        now: () => 0,
        schedule: () => 1,
        cancel: () => {},
        send: value => { sent.push(value); throw new Error("boom"); }
    });
    c.offer(0.1);
    c.offer(0.2); // not stuck in flight after the throw
    assert.deepStrictEqual(sent, [0.1, 0.2]);
    c.destroy();
});



test("formatCount caps at 99+", () => {
    assert.strictEqual(L.formatCount(0), "0");
    assert.strictEqual(L.formatCount(99), "99");
    assert.strictEqual(L.formatCount(100), "99+");
    assert.strictEqual(L.formatCount(500), "99+");
    assert.strictEqual(L.formatCount("x"), "0");
});

test("shortTimeRange shortens whole hours only", () => {
    assert.strictEqual(L.shortTimeRange("22:00", "07:00"), "22–7");
    assert.strictEqual(L.shortTimeRange("22:30", "07:00"), "22:30–07:00");
    assert.strictEqual(L.shortTimeRange("x", "07:00"), "x–07:00");
});

test("dndToggle: timed DND switches off, schedule gives feedback", () => {
    const sched = { enabled: true, start: "22:00", end: "07:00", days: [1,2,3,4,5,6,7] };
    const day = new Date(2026, 11, 30, 14, 0).getTime();   // Wed 14:00
    const night = new Date(2026, 11, 30, 23, 0).getTime(); // Wed 23:00
    // Off -> manual on.
    assert.deepStrictEqual(
        L.dndToggle({ manual: false, until: null, schedule: sched }, day),
        { manual: true, until: null, feedback: null });
    // Timed -> off (0.2.6 wrongly converted it to manual).
    assert.deepStrictEqual(
        L.dndToggle({ manual: false, until: day + 3600000, schedule: sched }, day),
        { manual: false, until: null, feedback: null });
    // Manual -> off.
    assert.deepStrictEqual(
        L.dndToggle({ manual: true, until: null, schedule: null }, day),
        { manual: false, until: null, feedback: null });
    // Schedule only -> unchanged, feedback.
    assert.deepStrictEqual(
        L.dndToggle({ manual: false, until: null, schedule: sched }, night),
        { manual: false, until: null, feedback: "schedule" });
    // Manual+until cleared but schedule maintains -> feedback.
    assert.deepStrictEqual(
        L.dndToggle({ manual: true, until: night + 3600000, schedule: sched }, night),
        { manual: false, until: null, feedback: "schedule" });
    assert.deepStrictEqual(
        L.dndToggle({ manual: false, until: night + 3600000, schedule: sched }, night),
        { manual: false, until: null, feedback: "schedule" });
});

test("scheduleProblem flags settings-window mistakes", () => {
    assert.strictEqual(L.scheduleProblem(null), null);
    assert.strictEqual(L.scheduleProblem(
        { enabled: false, start: "x", end: "x", days: [] }), null);
    assert.strictEqual(L.scheduleProblem(
        { enabled: true, start: "22:00", end: "07:00", days: [1] }), null);
    assert.strictEqual(L.scheduleProblem(
        { enabled: true, start: "22:00", end: "22:00", days: [1] }), "time");
    assert.strictEqual(L.scheduleProblem(
        { enabled: true, start: "este", end: "07:00", days: [1] }), "time");
    assert.strictEqual(L.scheduleProblem(
        { enabled: true, start: "22:00", end: "07:00", days: [] }), "days");
    assert.strictEqual(L.scheduleProblem(
        { enabled: true, start: "22:00", end: "07:00", days: "0,8" }), "days");
});

test("filtered deletion removes only shown entries", () => {
    const a = L.makeEntry({ appName: "Chat", title: "alma" }, now);
    const b = L.makeEntry({ appName: "Chat", title: "körte" }, now);
    const c = L.makeEntry({ appName: "Mail", title: "alma levél" }, now);
    const visible = L.searchEntries([a, b, c], "alma");
    const kept = L.removeEntriesByIds([a, b, c], visible.map(e => e.id));
    assert.deepStrictEqual(kept.map(e => e.id), [b.id]); // hidden entry survives
    assert.strictEqual(L.removeEntriesByIds([a, b], []).length, 2);
    assert.strictEqual(L.removeEntriesByIds([a, b], null).length, 2);
});

test("seen notification: update, tombstone after delete, new", () => {
    const notif = { title: "x" };
    const other = { title: "y" };
    const entry = L.makeEntry({ appName: "Chat", title: "1" }, now);
    const seen = [{ notification: notif, entryId: entry.id }];
    assert.strictEqual(
        L.seenNotificationAction(seen, notif, [entry]).action, "update");
    // Entry deleted while notification lives: no resurrection.
    assert.strictEqual(
        L.seenNotificationAction(seen, notif, []).action, "tombstone");
    assert.strictEqual(
        L.seenNotificationAction(seen, other, [entry]).action, "new");
    assert.strictEqual(
        L.seenNotificationAction([], notif, []).action, "new");
    assert.strictEqual(
        L.seenNotificationAction(null, notif, null).action, "new");
});

test("schedule overnight across spring DST (Europe/Budapest)", () => {
    // 2027-03-28 is the spring-forward Sunday in Europe/Budapest
    // (02:00 -> 03:00, a 23-hour day). Saturday-night schedule
    // 22:00-07:00 must cover Sunday 03:30 and 06:30 local, and
    // Sunday-night must not leak into Monday dawn unless listed.
    // These Date constructions are local-time; the calendar-day
    // subtraction is what is under test (24h subtraction lands on
    // the wrong weekday in the small hours of a 23-hour day).
    const satNight = { enabled: true, start: "22:00", end: "07:00", days: [6] };
    assert.strictEqual(L.isScheduleActive(satNight, new Date(2027, 2, 27, 23, 0)), true);
    assert.strictEqual(L.isScheduleActive(satNight, new Date(2027, 2, 28, 3, 30)), true);
    assert.strictEqual(L.isScheduleActive(satNight, new Date(2027, 2, 28, 6, 30)), true);
    assert.strictEqual(L.isScheduleActive(satNight, new Date(2027, 2, 28, 23, 0)), false);
    assert.strictEqual(L.isScheduleActive(satNight, new Date(2027, 2, 29, 3, 0)), false);
    const sunNight = { enabled: true, start: "22:00", end: "07:00", days: [7] };
    assert.strictEqual(L.isScheduleActive(sunNight, new Date(2027, 2, 28, 3, 30)), false);
    assert.strictEqual(L.isScheduleActive(sunNight, new Date(2027, 2, 29, 3, 0)), true);
});

test("sanitizeState repairs or drops malformed persisted state", () => {
    const empty = L.sanitizeState(null, now);
    assert.deepStrictEqual(empty.entries, []);
    assert.strictEqual(L.sanitizeState("garbage", now).dndUntil, null);
    assert.strictEqual(L.sanitizeState([1, 2], now).entries.length, 0);
    const s = L.sanitizeState({
        entries: [
            { id: "a", appName: "Chat", title: "<b>Szia</b>", body: "x",
              time: now - 1000, urgency: 99, read: "yes", suppressed: true },
            { id: "a", appName: "Mail", title: "dup id", time: now + 999999 },
            { appName: 42, title: null, time: "tegnap" },
            "not an object",
            { id: "b", appName: "Mail", title: "ok", time: now - 2000 }
        ],
        quietApps: ["name:chat", "name:chat", 42, "", "name:mail"],
        language: "de",
        dndManual: "yes",
        dndUntil: now + 3600000,
        dndUntilKind: "hour",
        airplaneSaved: { wifi: true, bluetooth: "yes" }
    }, now);
    assert.strictEqual(s.entries.length, 3);
    assert.strictEqual(s.entries[0].title, "Szia");
    assert.strictEqual(s.entries[0].urgency, 3);
    assert.strictEqual(s.entries[0].read, false);
    assert.strictEqual(s.entries[0].suppressed, true);
    assert.notStrictEqual(s.entries[1].id, "a"); // duplicate id repaired
    assert.strictEqual(s.entries[1].time, now);  // future clamped
    assert.deepStrictEqual(s.quietApps, ["name:chat", "name:mail"]);
    assert.strictEqual(s.language, null);
    assert.strictEqual(s.dndManual, false);
    assert.strictEqual(s.dndUntil, now + 3600000);
    assert.strictEqual(s.dndUntilKind, "hour");
    assert.deepStrictEqual(s.airplaneSaved, { wifi: true, bluetooth: null });
    // Absurd or past dndUntil is discarded, kind with it.
    assert.strictEqual(L.sanitizeState(
        { dndUntil: now + 365 * DAY, dndUntilKind: "hour" }, now).dndUntil, null);
    assert.strictEqual(L.sanitizeState(
        { dndUntil: now - 1, dndUntilKind: "hour" }, now).dndUntilKind, null);
    assert.strictEqual(L.sanitizeState(
        { dndUntil: "holnap" }, now).dndUntil, null);
    assert.strictEqual(L.sanitizeState(
        { entries: "sok", quietApps: "mind", airplaneSaved: [1] }, now)
        .entries.length, 0);
    assert.strictEqual(L.sanitizeState({ language: "hu" }, now).language, "hu");
});

test("banner poll backoff retries then gives up", () => {
    assert.deepStrictEqual([0, 1, 2, 3, 4].map(i => L.bannerPollDelayMs(i)),
        [250, 500, 1000, 2000, 4000]);
    assert.strictEqual(L.bannerPollDelayMs(5), null);
    assert.strictEqual(L.bannerPollDelayMs(-1), null);
});

test("brightness fraction floor is 2%", () => {
    assert.strictEqual(L.clampBrightnessFraction(0), 0.02);
    assert.strictEqual(L.clampBrightnessFraction(0.01), 0.02);
    assert.strictEqual(L.clampBrightnessFraction(0.5), 0.5);
    assert.strictEqual(L.clampBrightnessFraction(2), 1);
    assert.strictEqual(L.clampBrightnessFraction("x"), 0.02);
});

test("panel layout fits every state on real monitor heights", () => {
    // Measured 0.3.1 chrome (701px editor open) plus menu actor
    // padding/border and the panel itself must stay on screen.
    for (const monitor of [600, 720, 768, 900, 1080, 1440])
        for (const editor of [false, true])
            for (const panel of [40, 50]) {
                const layout = L.panelLayout(monitor, editor, panel);
                const total = layout.chrome + layout.listHeight +
                    L.PANEL_MENU_CHROME + panel;
                assert.ok(total <= monitor,
                    `${monitor} editor=${editor} panel=${panel}: ${total}`);
                assert.ok(layout.listHeight === 0 ||
                    layout.listHeight >= L.LIST_MIN_HEIGHT);
                assert.ok(layout.listHeight <= L.LIST_MAX_HEIGHT);
            }
    // Live case: 1080p, 50px panel, editor open. The old model
    // gave a 380px list and clipped the first tile row.
    const live = L.panelLayout(1080, true, 50);
    assert.strictEqual(live.compact, false);
    assert.strictEqual(live.hideHistory, false);
    assert.ok(live.listHeight >= 240 && live.listHeight < L.LIST_MAX_HEIGHT);
    assert.strictEqual(L.listHeight(1080, false, 50), L.LIST_MAX_HEIGHT);
    // Short screens compact instead of clipping; very short
    // screens with the editor open hide history rows first.
    assert.strictEqual(L.panelLayout(768, true, 40).compact, true);
    assert.strictEqual(L.panelLayout(768, true, 40).hideHistory, false);
    assert.strictEqual(L.panelLayout(600, true, 40).hideHistory, true);
    assert.strictEqual(L.panelLayout(600, false, 40).hideHistory, false);
    assert.strictEqual(L.listHeight(null, false, null), L.LIST_MAX_HEIGHT);
});

test("entry card bounds title and body lines", () => {
    const e = { title: "T".repeat(200), read: true,
        body: "egy\nkettő\nhárom\nnégy\nöt" };
    const markup = L.entryCardMarkup(e, "meta");
    const lines = markup.split("\n");
    assert.ok(lines[0].length <= L.MAX_CARD_TITLE_LENGTH + 10); // <b>…</b> + ellipsis
    assert.ok(lines[0].includes("…"));
    // title + at most 3 body lines + meta
    assert.ok(lines.length <= 1 + L.MAX_CARD_BODY_LINES + 1);
    assert.ok(markup.includes("három…"));
    assert.ok(!markup.includes("négy"));
});

test("value coalescer watchdog releases a stuck in-flight call", () => {
    let clock = 0;
    const timers = new Map();
    let nextId = 1;
    const sent = [];
    const dones = [];
    let watchdogFired = 0;
    const c = L.createValueCoalescer({
        intervalMs: 0,
        watchdogMs: 5000,
        onWatchdog: () => { watchdogFired++; },
        now: () => clock,
        schedule: (delay, fn) => { const id = nextId++; timers.set(id, { at: clock + delay, fn }); return id; },
        cancel: id => timers.delete(id),
        send: (value, done) => { sent.push(value); dones.push(done); }
    });
    const advance = ms => {
        clock += ms;
        for (const [id, t] of Array.from(timers)) {
            if (t.at <= clock) { timers.delete(id); t.fn(); }
        }
    };
    c.offer(0.1);            // sent, done never called (lost callback)
    c.offer(0.2);            // pending behind the stuck call
    assert.deepStrictEqual(sent, [0.1]);
    advance(4999);
    assert.deepStrictEqual(sent, [0.1]);
    advance(1);              // watchdog: slot released, pending sent
    assert.strictEqual(watchdogFired, 1);
    assert.deepStrictEqual(sent, [0.1, 0.2]);
    dones[0]();              // late done of the stuck call: ignored
    assert.strictEqual(c.inFlight, true); // second call still in flight
    dones[1]();
    assert.strictEqual(c.inFlight, false);
    c.offer(0.3);            // coalescer fully usable again
    assert.deepStrictEqual(sent, [0.1, 0.2, 0.3]);
    dones[2]();
    c.destroy();
    assert.strictEqual(timers.size, 0); // no watchdog left behind
});


test("entry list helpers are null-safe (constructor callback safety)", () => {
    assert.deepStrictEqual(L.pruneEntries(undefined, Date.now(), 3, 0), []);
    assert.deepStrictEqual(L.pruneEntries(null, Date.now(), 3, 0), []);
    assert.deepStrictEqual(L.searchEntries(undefined, "x"), []);
    assert.deepStrictEqual(L.groupEntries(undefined), []);
    assert.strictEqual(L.unreadCount(undefined), 0);
    assert.deepStrictEqual(L.removeEntry(undefined, "a"), []);
    assert.deepStrictEqual(L.removeGroup(null, "k"), []);
    assert.deepStrictEqual(L.removeEntriesByIds(undefined, ["a"]), []);
    L.markAllRead(undefined); // must not throw
});


test("duplicate notifications merge inside five minutes with count", () => {
    const fields = { appName: "Phone", title: "Connected", body: "40%",
        urgency: 1, suppressed: true };
    const entries = [L.makeEntry(fields, now)];
    entries[0].read = true;
    const merged = L.mergeDuplicateNotification(entries, fields, now + 60000);
    assert.strictEqual(merged, entries[0]);
    assert.strictEqual(entries.length, 1);
    assert.strictEqual(entries[0].count, 2);
    assert.strictEqual(entries[0].time, now + 60000);
    assert.strictEqual(entries[0].read, false);
    L.mergeDuplicateNotification(entries, fields, now + 120000);
    assert.strictEqual(entries[0].count, 3);
    // Group/panel unread counts entries, not occurrences.
    assert.strictEqual(L.unreadCount(entries), 1);
    assert.strictEqual(L.groupEntries(entries)[0].unread, 1);
    assert.ok(L.entryCardMarkup(entries[0], "meta").includes("×3"));
});

test("duplicate merge window, newest-only and content rules", () => {
    const fields = { appName: "Phone", title: "Connected", body: "40%",
        urgency: 1, suppressed: true };
    const old = [L.makeEntry(fields, now)];
    assert.strictEqual(L.mergeDuplicateNotification(
        old, fields, now + L.DUPLICATE_MERGE_WINDOW_MS + 1), null);
    assert.strictEqual(old[0].count, 1);
    // Different body, app or silenced state never merges.
    const entries = [L.makeEntry(fields, now)];
    assert.strictEqual(L.mergeDuplicateNotification(entries,
        { ...fields, body: "41%" }, now + 1000), null);
    assert.strictEqual(L.mergeDuplicateNotification(entries,
        { ...fields, appName: "Other" }, now + 1000), null);
    assert.strictEqual(L.mergeDuplicateNotification(entries,
        { ...fields, suppressed: false }, now + 1000), null);
    // Only the newest entry absorbs: an intervening notification
    // makes the repeat a separate entry.
    const mixed = [L.makeEntry({ appName: "Mail", title: "Hi" }, now + 2000),
        L.makeEntry(fields, now)];
    assert.strictEqual(L.mergeDuplicateNotification(
        mixed, fields, now + 3000), null);
    assert.strictEqual(mixed[1].count, 1);
});

test("critical notifications never merge", () => {
    const critical = { appName: "Phone", title: "Alarm", body: "",
        urgency: 3, suppressed: false };
    const entries = [L.makeEntry(critical, now)];
    assert.strictEqual(L.mergeDuplicateNotification(
        entries, critical, now + 1000), null);
    const normal = [L.makeEntry({ ...critical, urgency: 1 }, now)];
    assert.strictEqual(L.mergeDuplicateNotification(
        normal, critical, now + 1000), null);
});

test("count survives sanitize, old state without count loads", () => {
    const s = L.sanitizeState({ entries: [
        { id: "a", appName: "Phone", title: "Connected", time: now, count: 5 },
        { id: "b", appName: "Phone", title: "Old", time: now - 1000 },
        { id: "c", appName: "Phone", title: "Bad", time: now - 2000, count: "x" }
    ] }, now);
    assert.deepStrictEqual(s.entries.map(e => e.count), [5, 1, 1]);
});

test("airplane unknown radio is saved unknown and never restored", () => {
    let r = L.airplaneToggle({ wifi: true, bluetooth: null }, null);
    assert.deepStrictEqual(r.save, { wifi: true, bluetooth: null });
    assert.strictEqual(L.isAirplaneOn({ wifi: false, bluetooth: null }, r.save), true);
    r = L.airplaneToggle({ wifi: false, bluetooth: null }, r.save);
    assert.deepStrictEqual(r.set, { wifi: true, bluetooth: null });
    assert.strictEqual(r.save, null);
});

test("stale airplane saved state clears on external radio-on", () => {
    const saved = { wifi: true, bluetooth: false };
    assert.deepStrictEqual(L.clearStaleAirplaneSaved(
        { wifi: false, bluetooth: false }, saved), saved);
    assert.strictEqual(L.clearStaleAirplaneSaved(
        { wifi: true, bluetooth: false }, saved), null);
    assert.strictEqual(L.clearStaleAirplaneSaved(
        { wifi: null, bluetooth: true }, saved), null);
    assert.deepStrictEqual(L.clearStaleAirplaneSaved(
        { wifi: null, bluetooth: false }, { wifi: "x", bluetooth: false }),
        { wifi: null, bluetooth: false });
});


console.log("\n" + passed + " passed, " + failed + " failed");
process.exit(failed ? 1 : 0);
