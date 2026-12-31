// ZsCenter - notification center and control center for Cinnamon.
//
// Notification capture and DND banner suppression:
// The stock applet only learns about a notification through the
// "notify-applet-update" signal, which MessageTray emits AFTER the
// banner has been hidden (js/ui/messageTray.js _hideNotificationCompleted
// in Cinnamon 6.8). That is too late to suppress a banner, and the
// stock display-notifications=false switch discards notifications
// entirely, so it cannot be used for Do Not Disturb with history.
//
// ZsCenter therefore wraps Main.messageTray._onNotify (internal API,
// Cinnamon 6.8) with a guarded, fail-open wrapper:
//  - the wrapper copies the notification into history first,
//  - if DND or a per-app "quiet" rule applies, it destroys the
//    notification object instead of letting the banner show,
//  - in every other case, and on ANY error inside the wrapper, it
//    calls the original _onNotify unchanged.
// Critical banners: stock Cinnamon never hides them on its own
// (messageTray _updateState excludes critical notifications from
// timeout expiry, even though _showNotificationCompleted arms a
// 10 second timeout when an applet handles notifications). ZsCenter
// therefore dismisses a shown critical banner itself after a set
// time (default 30 s, adjustable) through the same
// notification.destroy(EXPIRED) path the tray uses for expiry; the
// history copy and unread count are already recorded and stay. If
// the tray shape is not as expected, no timer is armed and the
// banner simply behaves as stock (fail open).
// Normal/low banners: the display time is adjustable too
// (bannerTimeoutSeconds, 0 = system default). Stock hides these
// banners itself, so a set duration re-arms the tray's own
// _updateNotificationTimeout when the banner is shown (allowing
// longer than stock) and also dismisses through destroy(EXPIRED)
// at the same moment (allowing shorter). Critical banners keep
// their separate setting and never take this path.
//
// If the internal API is not shaped as expected, the wrapper is not
// installed at all and ZsCenter falls back to notify-applet-update
// capture (history works, banner suppression does not). The DND tile
// says so in that case. The wrapper is removed when the applet leaves
// the panel. ZsCenter replaces the stock notifications applet; do not
// run both at once.
//
// Interface language: strings come from the bundled dictionary
// (zscenterTranslations.js, generated from the .po files), chosen by
// the language setting (auto = system language, Hungarian or English
// can be forced). Gettext alone silently mixed languages live in
// 0.2.0: the English catalog was resolved, and its five then
// mistranslated entries showed Hungarian while everything else was
// English. The .mo files remain for the settings window, which
// translates through gettext.

const Applet = imports.ui.applet;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Main = imports.ui.main;
const Mainloop = imports.mainloop;
const MessageTray = imports.ui.messageTray;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const SignalManager = imports.misc.signalManager;
const St = imports.gi.St;
const ByteArray = imports.byteArray;
const Pango = imports.gi.Pango;

const UUID = "zscenter@zstari";
let AppletDir = "";
try {
    AppletDir = imports.ui.appletManager.appletMeta[UUID].path;
    imports.searchPath.push(AppletDir);
} catch (e) { /* module load below is the real test */ }
const Logic = imports.zscenterLogic.Logic;
const Controls = imports.zscenterControls;
const Translations = imports.zscenterTranslations.Translations;

const Gettext = imports.gettext;
try {
    Gettext.bindtextdomain(UUID, GLib.get_home_dir() + "/.local/share/locale");
} catch (e) { /* bundled dictionary still works */ }
let currentLanguage = "en";
try {
    currentLanguage = Logic.resolveLanguage("auto", GLib.get_language_names());
} catch (e) { /* English fallback */ }
function _(text) {
    const dict = Translations[currentLanguage];
    if (dict && dict[text])
        return dict[text];
    return Gettext.dgettext(UUID, text);
}

const STATE_DIR = GLib.get_home_dir() + "/.local/state/zscenter";
const STATE_FILE = STATE_DIR + "/state.json";


// Log an error with name, message and stack (never notification
// text), so one log line identifies the failing stage (0.2.9: the
// 0.2.8 fallback swallowed the constructor error entirely).
function logStageError(context, e) {
    try {
        const name = (e && e.name) || "Error";
        const message = (e && e.message) || String(e);
        const stack = (e && e.stack) || "";
        global.logError("ZsCenter: " + context + " failed: " +
            name + ": " + message + (stack ? "\n" + stack : ""));
    } catch (e2) { /* logging must never throw */ }
}

class ZsCenterApplet extends Applet.TextIconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        try { this.setAllowedLayout(Applet.AllowedLayout.BOTH); } catch (e) {}
        // The base class owns the orientation field and exposes the
        // panel height through a getter-only property (Cinnamon 6.8
        // js/ui/applet.js): assigning to either name here throws or
        // shadows base state. The constructor argument is kept under
        // an own name for the list-height calculation (0.3.0: the
        // old assignment threw and the applet never loaded).
        this._zsPanelHeightPx = panelHeight;
        this._sessionStart = Date.now();
        this._destroyed = false;
        this._ready = false;
        this._stageErrors = [];

        // Every field exists BEFORE settings are bound (0.2.9):
        // a settings callback, whenever Cinnamon fires it, must
        // never meet an undefined field. Defaults mirror
        // settings-schema.json.
        this.retentionDays = 3;
        this.ignoreTransientNotifications = true;
        this.criticalBypassesDnd = true;
        this.criticalBannerAutoHide = true;
        this.criticalBannerTimeoutSeconds = 30;
        this.bannerTimeoutSeconds = 0;
        this.showNotificationCount = true;
        this.dndScheduleEnabled = false;
        this.dndScheduleStart = "22:00";
        this.dndScheduleEnd = "07:00";
        this.dndScheduleDays = "1,2,3,4,5,6,7";
        this.language = "auto";
        this.keyOpen = "<Super>n";
        this.keyDnd = "<Shift><Super>n";
        this.settings = null;
        this._state = { entries: [], quietApps: [], language: null,
            dndManual: false, dndUntil: null, dndUntilKind: null,
            airplaneSaved: null };
        this._savedLanguage = null;
        this._entries = [];
        this._quietApps = [];
        this._dndManual = false;
        this._dndUntil = null;
        this._dndUntilKind = null;
        this._airplaneSaved = null;
        this._airplaneTransitionUntil = 0;
        this._collapsedGroups = new Set();
        this._searchQuery = "";
        this._dndEditorOpen = false;
        this._dndEditorHasError = false;
        this._seenNotifications = [];
        this._saveTimeoutId = 0;
        this._dndTimeoutId = 0;
        this._pruneTimeoutId = 0;
        this._bannerTimers = new Map();
        this._notifSettings = null;
        this._appSettingsCache = {};
        this.menuManager = null;
        this.menu = null;
        this._tiles = {};
        this._dndButtons = {};
        this._menuRoot = null;
        this._searchRow = null;
        this._muteLegend = null;
        this._sliderCard = null;
        this._listScroll = null;
        this.signals = null;
        this._suppressionActive = false;
        this._wifi = this._bluetooth = this._nightLight = null;
        this._volume = this._brightness = null;

        // Each constructor stage is guarded on its own (0.2.9):
        // one stage failing degrades that part and logs name,
        // message and stack, the applet and its panel still load.
        // The 0.2.7-0.2.9 live failure was proven in 0.3.0 to sit
        // before these stages: an assignment to a getter-only base
        // property threw in the constructor prologue.
        this._stage("state", () => {
            // Own state first: it also carries the explicit
            // language choice, so a forced Hungarian/English
            // interface survives a Cinnamon settings reset.
            this._state = this._loadState();
            this._savedLanguage = (this._state.language === "hu" ||
                this._state.language === "en") ? this._state.language : null;
            this._entries = Logic.pruneEntries(
                this._state.entries, Date.now(), this.retentionDays,
                this._sessionStart);
            this._quietApps = this._state.quietApps;
            this._dndManual = this._state.dndManual;
            this._dndUntil = this._state.dndUntil;
            this._dndUntilKind = this._state.dndUntilKind;
            this._airplaneSaved = this._state.airplaneSaved;
        });

        this._stage("settings", () => {
            this.settings = new Settings.AppletSettings(
                this, metadata.uuid, instanceId);
            const bind = (key, callback) => {
                try {
                    // bind() reports failure by returning false, not
                    // by throwing (Cinnamon 6.8 js/ui/settings.js);
                    // a silently failed language bind would leave
                    // the field on "auto" with no trace in the log.
                    if (this.settings.bind(key, key, callback) === false)
                        global.logError("ZsCenter: settings bind failed: " + key);
                } catch (e) {
                    logStageError("settings bind " + key, e);
                }
            };
            bind("retentionDays", () => this._pruneAndRefresh());
            bind("ignoreTransientNotifications");
            bind("criticalBypassesDnd", () => this._refreshDndEditor());
            bind("criticalBannerAutoHide", () => {
                if (!this.criticalBannerAutoHide)
                    this._cancelBannerTimers("critical");
            });
            bind("criticalBannerTimeoutSeconds");
            bind("bannerTimeoutSeconds", () => {
                if (!(this.bannerTimeoutSeconds > 0))
                    this._cancelBannerTimers("normal");
            });
            bind("showNotificationCount", () => this._updatePanel());
            bind("dndScheduleEnabled", () => this._dndChanged());
            bind("dndScheduleStart", () => this._dndChanged());
            bind("dndScheduleEnd", () => this._dndChanged());
            bind("dndScheduleDays", () => this._dndChanged());
            bind("language", () => this._languageChanged());
            bind("keyOpen", () => this._setKeybindings());
            bind("keyDnd", () => this._setKeybindings());
        });
        this._stage("language", () => {
            // Reconcile the two stores before the menu is built:
            // an explicit setting re-seeds the saved choice (it
            // may have been chosen while the applet was not
            // running), and a saved choice surviving a settings
            // reset to Auto is written back into the settings, so
            // the settings window shows the real state. If the
            // bind failed silently, read the value directly.
            let setting = this.language;
            if (setting !== "hu" && setting !== "en" &&
                this.settings &&
                typeof this.settings.getValue === "function") {
                try {
                    const value = this.settings.getValue("language");
                    if (value === "hu" || value === "en")
                        setting = value;
                } catch (e) { /* saved choice still applies */ }
            }
            const reconciled = Logic.reconcileLanguage(
                setting, this._savedLanguage);
            this._savedLanguage = reconciled.savedLanguage;
            if (reconciled.settingValue && this.settings &&
                typeof this.settings.setValue === "function") {
                try {
                    this.settings.setValue(
                        "language", reconciled.settingValue);
                } catch (e) { /* panel language is still correct */ }
            }
            if (reconciled.changed)
                this._saveState();
            currentLanguage = Logic.resolveLanguage(setting,
                GLib.get_language_names(), this._savedLanguage);
        });
        // Retention may come from settings, prune once more with it.
        this._stage("prune", () => {
            this._entries = Logic.pruneEntries(
                this._entries, Date.now(), this.retentionDays,
                this._sessionStart);
        });

        this._stage("notification settings", () => {
            this._notifSettings = new Gio.Settings({
                schema_id: "org.cinnamon.desktop.notifications"
            });
        });

        this._stage("menu", () => {
            this.menuManager = new PopupMenu.PopupMenuManager(this);
            this.menu = new Applet.AppletPopupMenu(this, orientation);
            this.menuManager.addMenu(this.menu);
            try { this.menu.box.add_style_class_name("zscenter-menu"); }
            catch (e) {}
            this._buildMenu();
            this.menu.connect("open-state-changed", (menu, open) => {
                if (open) {
                    this._resizeList();
                    // Fresh radio state on every open: a tile must
                    // never show (or toggle from) a stale cache
                    // after sleep/wake or an external change.
                    if (this._wifi && typeof this._wifi.refresh === "function")
                        this._wifi.refresh();
                    if (this._bluetooth &&
                        typeof this._bluetooth.refresh === "function")
                        this._bluetooth.refresh();
                    if (this._brightness &&
                        typeof this._brightness.refresh === "function")
                        this._brightness.refresh();
                    this._refreshTiles();
                    this._refreshDndEditor();
                    this._refreshList();
                } else {
                    // Mark read on close, not on open: clearing the
                    // unread count label on open shrinks/moves the
                    // applet actor between mouse press and release,
                    // and Cinnamon then treats the release as an
                    // outside click and closes the menu instantly
                    // (0.1.0 live-test bug).
                    Logic.markAllRead(this._entries);
                    this._updatePanel();
                    this._scheduleSave();
                }
            });
        });
        if (!this.menu)
            this._stage("fallback menu", () => this._buildFallbackMenu(orientation));

        // Controls (each isolated; a failure greys out only its tile)
        const tileChanged = () => this._refreshTiles();
        this._wifi = this._makeControl(() => new Controls.WifiControl(tileChanged));
        this._bluetooth = this._makeControl(() => new Controls.BluetoothControl(tileChanged));
        this._nightLight = this._makeControl(() => new Controls.NightLightControl(tileChanged));
        this._volume = this._makeControl(() => new Controls.VolumeControl(() => this._refreshSliders()));
        this._brightness = this._makeControl(() => new Controls.BrightnessControl(() => this._refreshSliders()));

        this._stage("notification signal", () => {
            this.signals = new SignalManager.SignalManager(null);
            this.signals.connect(Main.messageTray, "notify-applet-update",
                (mtray, notification) => this._onAppletUpdate(notification));
        });

        // Final steps are individually guarded, and the tray
        // wrapper is installed last: a failure above can never
        // leave a wrapper pointing at a half-built applet.
        for (const [name, step] of [
            ["keybindings", () => this._setKeybindings()],
            ["dnd", () => this._dndChanged()],
            ["panel", () => this._updatePanel()],
            ["tiles", () => this._refreshTiles()],
            ["list", () => this._refreshList()],
            ["prune schedule", () => this._schedulePrune()]
        ])
            this._stage(name, step);
        this._suppressionActive = this._installSuppressionWrapper();
        this._ready = true;
        // Persist a re-seeded explicit language choice right away;
        // later saves would carry it too, but a logout before the
        // first save must not lose it.
        if (this.language === "hu" || this.language === "en")
            this._stage("language save", () => this._saveState());
        this._stage("tiles", () => this._refreshTiles());
        if (this._stageErrors.length)
            global.logError("ZsCenter: loaded with degraded stages: " +
                this._stageErrors.join(", "));
    }

    // Run one constructor stage; on error log name/message/stack
    // and continue degraded instead of losing the whole applet.
    _stage(name, fn) {
        try {
            fn();
            return true;
        } catch (e) {
            this._stageErrors.push(name);
            logStageError("stage " + name, e);
            return false;
        }
    }

    // Minimal menu when the real one could not be built: the icon
    // must never be silent (0.2.8 fallback opened nothing).
    _buildFallbackMenu(orientation) {
        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);
        const label = new St.Label({
            text: _("ZsCenter could not start fully. Details are in the Cinnamon log."),
            style_class: "zscenter-fallback-label"
        });
        label.clutter_text.line_wrap = true;
        this.menu.addActor(label);
    }

    _displayNotificationsEnabled() {
        try {
            return !this._notifSettings ||
                this._notifSettings.get_boolean("display-notifications");
        } catch (e) {
            return true;
        }
    }

    _makeControl(factory) {
        try {
            return factory();
        } catch (e) {
            return { available: false, destroy: function () {} };
        }
    }

    _setAccessible(actor, text) {
        // accessible_name may not exist on older St; never let an
        // accessibility label break loading (0.2.8).
        try { actor.accessible_name = text; } catch (e) { /* optional */ }
    }

    // ---------- state persistence (0600 file in 0700 directory) ----------

    _loadState() {
        // Type-validated and sanitised field by field; a corrupt or
        // hand-edited file starts empty instead of breaking the
        // applet.
        try {
            const file = Gio.File.new_for_path(STATE_FILE);
            const [ok, contents] = file.load_contents(null);
            if (!ok)
                return Logic.sanitizeState(null, Date.now());
            return Logic.sanitizeState(
                JSON.parse(ByteArray.toString(contents)), Date.now());
        } catch (e) {
            // Never rethrow from the catch: if sanitizeState itself
            // is missing (stale cached module after an upgrade) or
            // throws, fall back to a plain empty state (0.2.8).
            try {
                return Logic.sanitizeState(null, Date.now());
            } catch (e2) {
                return { entries: [], quietApps: [], language: null,
                    dndManual: false, dndUntil: null, dndUntilKind: null,
                    airplaneSaved: null };
            }
        }
    }

    _scheduleSave() {
        if (this._destroyed || this._saveTimeoutId)
            return;
        this._saveTimeoutId = Mainloop.timeout_add(500, () => {
            this._saveTimeoutId = 0;
            if (!this._destroyed)
                this._saveState();
            return false;
        });
    }

    _saveState() {
        try {
            const dir = Gio.File.new_for_path(STATE_DIR);
            if (!dir.query_exists(null))
                dir.make_directory_with_parents(null);
            // Permissions are checked/repaired on every save, not
            // only at creation: notification text must
            // stay private even if modes were loosened meanwhile.
            dir.set_attribute_uint32("unix::mode", 0o700,
                Gio.FileQueryInfoFlags.NONE, null);
            const persistEntries = this.retentionDays > 0 ? this._entries : [];
            const data = JSON.stringify({
                version: 1,
                entries: persistEntries,
                quietApps: this._quietApps,
                language: this._savedLanguage,
                dndManual: this._dndManual,
                dndUntil: this._dndUntil,
                dndUntilKind: this._dndUntilKind || null,
                airplaneSaved: this._airplaneSaved
            });
            const file = Gio.File.new_for_path(STATE_FILE);
            file.replace_contents(ByteArray.fromString(data), null, false,
                Gio.FileCreateFlags.PRIVATE, null);
            file.set_attribute_uint32("unix::mode", 0o600,
                Gio.FileQueryInfoFlags.NONE, null);
        } catch (e) {
            // History is best-effort; never break the desktop over it.
            // Note: no notification text is ever logged.
            global.logError("ZsCenter: could not save state");
        }
    }

    _schedulePrune() {
        if (this._pruneTimeoutId)
            Mainloop.source_remove(this._pruneTimeoutId);
        this._pruneTimeoutId = Mainloop.timeout_add_seconds(3600, () => {
            this._pruneTimeoutId = 0;
            this._pruneAndRefresh();
            this._schedulePrune();
            return false;
        });
    }

    _pruneAndRefresh() {
        this._entries = Logic.pruneEntries(
            this._entries, Date.now(), this.retentionDays, this._sessionStart);
        this._updatePanel();
        this._refreshList();
        this._scheduleSave();
    }

    // ---------- DND ----------

    _dndConfig() {
        return {
            manual: this._dndManual,
            until: this._dndUntil,
            schedule: {
                enabled: this.dndScheduleEnabled,
                start: this.dndScheduleStart,
                end: this.dndScheduleEnd,
                days: Logic.parseDays(this.dndScheduleDays)
            }
        };
    }

    _dndActive() {
        return Logic.dndState(this._dndConfig(), Date.now()).active;
    }

    _dndChanged() {
        if (this._dndUntil && Date.now() >= this._dndUntil) {
            this._dndUntil = null;
            this._dndUntilKind = null;
        }
        if (this._dndTimeoutId) {
            Mainloop.source_remove(this._dndTimeoutId);
            this._dndTimeoutId = 0;
        }
        const ms = Logic.msUntilDndChange(this._dndConfig(), Date.now());
        if (ms !== null && ms > 0) {
            this._dndTimeoutId = Mainloop.timeout_add(Math.min(ms + 1000, 2147483647), () => {
                this._dndTimeoutId = 0;
                this._dndChanged();
                return false;
            });
        }
        this._updatePanel();
        this._refreshTiles();
        this._refreshDndEditor();
        this._scheduleSave();
    }

    _toggleDnd() {
        // Clicking the tile switches DND off (manual and timed
        // alike); when the schedule alone maintains it, say so
        // instead of pretending or silently converting timed DND
        // into manual DND.
        const result = Logic.dndToggle(this._dndConfig(), Date.now());
        this._dndManual = result.manual;
        this._dndUntil = result.until;
        if (!result.until)
            this._dndUntilKind = null;
        this._dndChanged();
        if (result.feedback === "schedule")
            this._flashDndSubtitle(_("Schedule is active"));
    }

    _turnOffDnd() {
        this._dndManual = false;
        this._dndUntil = null;
        this._dndUntilKind = null;
        this._dndChanged();
        if (this._dndActive())
            this._flashDndSubtitle(_("Schedule is active"));
    }

    _setDndUntil(timestamp, kind) {
        this._dndUntil = timestamp;
        this._dndUntilKind = kind || null;
        this._dndManual = false;
        this._dndChanged();
    }

    // Write a setting through the settings provider so the panel editor
    // and the settings window stay in sync; the bound property is also
    // updated immediately so the UI does not wait for the file watcher.
    _setSetting(key, value) {
        try {
            if (this.settings)
                this.settings.setValue(key, value);
        } catch (e) { /* local value below still applies for this session */ }
        this[key] = value;
    }

    _dndEditorError(text) {
        this._dndEditorHasError = !!text;
        if (this._dndEditorMessage)
            this._dndEditorMessage.set_text(text || "");
    }

    _toggleCriticalBypass() {
        this._setSetting("criticalBypassesDnd", !this.criticalBypassesDnd);
        this._refreshDndEditor();
    }

    _toggleScheduleEnabled() {
        this._dndEditorError(null);
        this._setSetting("dndScheduleEnabled", !this.dndScheduleEnabled);
        this._dndChanged();
    }

    _applyScheduleTime(which, value) {
        const start = which === "start" ? value : this.dndScheduleStart;
        const end = which === "end" ? value : this.dndScheduleEnd;
        if (!Logic.isValidScheduleRange(start, end)) {
            this._dndEditorError(_("Start and end must differ"));
            this._refreshDndEditor();
            return false;
        }
        this._dndEditorError(null);
        this._setSetting(which === "start" ? "dndScheduleStart" : "dndScheduleEnd", value);
        this._dndChanged();
        return true;
    }

    _stepScheduleTime(which, deltaMinutes) {
        const current = which === "start" ? this.dndScheduleStart : this.dndScheduleEnd;
        const stepped = Logic.stepTimeHHMM(current, deltaMinutes);
        if (stepped !== null)
            this._applyScheduleTime(which, stepped);
    }

    _commitScheduleTime(which, entry) {
        const normalized = Logic.normalizeTimeInput(entry.get_text());
        if (normalized === null) {
            this._dndEditorError(_("Invalid time (HH:MM)"));
            entry.set_text(which === "start" ? this.dndScheduleStart : this.dndScheduleEnd);
            return;
        }
        if (!this._applyScheduleTime(which, normalized))
            entry.set_text(which === "start" ? this.dndScheduleStart : this.dndScheduleEnd);
    }

    _toggleScheduleDay(day) {
        const days = Logic.parseDays(this.dndScheduleDays);
        if (days.includes(day) && days.length === 1) {
            this._dndEditorError(_("Select at least one day"));
            return;
        }
        this._dndEditorError(null);
        this._setSetting("dndScheduleDays", Logic.formatDays(Logic.toggleDay(days, day)));
        this._dndChanged();
    }

    // ---------- notification capture & suppression ----------

    _installSuppressionWrapper() {
        try {
            const tray = Main.messageTray;
            if (!tray || typeof tray._onNotify !== "function" ||
                !Array.isArray(tray._notificationQueue) ||
                tray._zscenterWrapped)
                return false;
            const original = tray._onNotify;
            const applet = this;
            const wrapper = function (source, notification) {
                if (applet._destroyed)
                    return original.call(tray, source, notification);
                let result = { suppress: false, recorded: false };
                try {
                    result = applet._handleIncoming(source, notification);
                } catch (e) {
                    result = { suppress: false, recorded: false }; // fail open
                }
                if (result.suppress) {
                    try {
                        notification.destroy(
                            MessageTray.NotificationDestroyedReason.DISMISSED);
                    } catch (e) { /* already gone */ }
                    return;
                }
                const returned = original.call(tray, source, notification);
                if (result.recorded) {
                    try {
                        applet._scheduleBannerAutoHide(notification);
                    } catch (e) { /* banner stays as stock */ }
                }
                return returned;
            };
            tray._onNotify = wrapper;
            tray._zscenterWrapped = true;
            this._originalOnNotify = original;
            this._wrapperOnNotify = wrapper;
            return true;
        } catch (e) {
            return false;
        }
    }

    _removeSuppressionWrapper() {
        try {
            const tray = Main.messageTray;
            // Restore only when our wrapper is still the installed
            // one; if something else wrapped the tray after us,
            // removing theirs would break it. Our buried wrapper
            // fails open once _destroyed is set.
            if (tray && this._wrapperOnNotify &&
                tray._onNotify === this._wrapperOnNotify) {
                tray._onNotify = this._originalOnNotify;
                delete tray._zscenterWrapped;
            }
        } catch (e) { /* nothing sensible to do */ }
        this._originalOnNotify = null;
        this._wrapperOnNotify = null;
    }

    // Mirrors the discard checks inside Cinnamon 6.8 _onNotify so that
    // globally disabled / per-app disabled notifications leave no trace
    // in history either. Returns {suppress, recorded}: suppress when
    // the banner must not show, recorded when a history copy was made.
    _handleIncoming(source, notification) {
        if (!this._displayNotificationsEnabled())
            return { suppress: false, recorded: false };
        if (!this._isAppEnabled(source))
            return { suppress: false, recorded: false };
        if (this.ignoreTransientNotifications && notification.isTransient)
            return { suppress: false, recorded: false };

        const appName = (source && source.title) || _("Unknown");
        const appId = this._sourceAppId(source);
        const key = Logic.appKey(appId, appName);
        const suppress = Logic.shouldSuppress({
            dndActive: this._dndActive(),
            quietApps: this._quietApps,
            appKey: key,
            urgency: notification.urgency,
            criticalBypassesDnd: this.criticalBypassesDnd
        });
        this._recordNotification(source, notification, appName, appId, key, suppress);
        return { suppress: suppress, recorded: true };
    }

    // ---------- banner auto-hide ----------

    // Arm (or re-arm, on a replaces-id update) the single auto-hide
    // timer for a shown banner. Critical banners use their own
    // setting; normal/low banners use bannerTimeoutSeconds
    // (0 = system default, no timer). The countdown starts when
    // the banner is actually shown, not while it waits in the queue
    // behind another banner. Any unexpected tray shape leaves the
    // banner untouched (fail open, stock behaviour).
    _scheduleBannerAutoHide(notification) {
        const critical = typeof notification.urgency === "number" &&
            notification.urgency >= Logic.URGENCY_CRITICAL;
        const timeoutMs = critical
            ? Logic.criticalBannerTimeoutMs({
                enabled: this.criticalBannerAutoHide,
                seconds: this.criticalBannerTimeoutSeconds,
                urgency: notification.urgency,
                suppressed: false
            })
            : Logic.bannerTimeoutMs({
                seconds: this.bannerTimeoutSeconds,
                urgency: notification.urgency,
                suppressed: false
            });
        if (timeoutMs === null || notification._destroyed)
            return;
        const tray = Main.messageTray;
        if (!tray || !Array.isArray(tray._notificationQueue) ||
            typeof notification.destroy !== "function" ||
            typeof notification.connect !== "function")
            return;
        this._cancelBannerTimer(notification);
        const entry = {
            timeoutId: 0,
            destroySignalId: 0,
            pollAttempt: 0,
            kind: critical ? "critical" : "normal"
        };
        entry.destroySignalId = notification.connect("destroy",
            () => this._cancelBannerTimer(notification, true));
        this._bannerTimers.set(notification, entry);
        const waitForShown = () => {
            entry.timeoutId = 0;
            if (this._destroyed || notification._destroyed ||
                !this._bannerTimers.has(notification))
                return false;
            if (tray._notification === notification) {
                // Stock hides normal/low banners on its own timer;
                // re-arm that timer with the set duration so a
                // longer-than-stock time is honoured too. Guarded:
                // a different tray shape simply keeps stock timing,
                // and our own dismiss below still applies.
                if (!critical &&
                    typeof tray._updateNotificationTimeout === "function") {
                    try { tray._updateNotificationTimeout(timeoutMs); }
                    catch (e) { /* stock timing stays */ }
                }
                entry.timeoutId = Mainloop.timeout_add(timeoutMs, () => {
                    entry.timeoutId = 0;
                    this._dismissBanner(notification);
                    return false;
                });
            } else if (tray._notificationQueue.includes(notification)) {
                entry.pollAttempt = 0;
                entry.timeoutId = Mainloop.timeout_add(250, waitForShown);
            } else {
                // Neither shown nor queued yet: retry a few times
                // with backoff before giving up, the banner may
                // enter the tray a tick later.
                const delay = Logic.bannerPollDelayMs(entry.pollAttempt);
                if (delay !== null) {
                    entry.pollAttempt++;
                    entry.timeoutId = Mainloop.timeout_add(delay, waitForShown);
                } else {
                    this._cancelBannerTimer(notification);
                }
            }
            return false;
        };
        waitForShown();
    }

    _dismissBanner(notification) {
        this._cancelBannerTimer(notification);
        try {
            const tray = Main.messageTray;
            if (!notification._destroyed && tray &&
                tray._notification === notification)
                notification.destroy(
                    MessageTray.NotificationDestroyedReason.EXPIRED);
        } catch (e) { /* banner stays; history is already kept */ }
    }

    _cancelBannerTimer(notification, fromDestroySignal) {
        const entry = this._bannerTimers.get(notification);
        if (!entry)
            return;
        this._bannerTimers.delete(notification);
        if (entry.timeoutId)
            Mainloop.source_remove(entry.timeoutId);
        if (entry.destroySignalId && !fromDestroySignal) {
            try { notification.disconnect(entry.destroySignalId); }
            catch (e) { /* already disconnected */ }
        }
    }

    // kind: "critical", "normal", or undefined for all timers.
    _cancelBannerTimers(kind) {
        for (const [notification, entry] of
             Array.from(this._bannerTimers.entries()))
            if (!kind || entry.kind === kind)
                this._cancelBannerTimer(notification);
    }

    _sourceAppId(source) {
        try {
            if (source && source.app && typeof source.app.get_id === "function")
                return source.app.get_id();
            if (source && source.desktopEntryHint)
                return source.desktopEntryHint;
        } catch (e) { /* fall through */ }
        return null;
    }

    _isAppEnabled(source) {
        const settingsId = Logic.appSettingsId(this._sourceAppId(source));
        if (!settingsId)
            return true;
        try {
            if (!this._appSettingsCache[settingsId]) {
                this._appSettingsCache[settingsId] = new Gio.Settings({
                    schema_id: "org.cinnamon.desktop.notifications.application",
                    path: "/org/cinnamon/desktop/notifications/application/" + settingsId + "/"
                });
            }
            return this._appSettingsCache[settingsId].get_boolean("enabled");
        } catch (e) {
            return true;
        }
    }

    _notificationBody(notification) {
        try {
            const highlighter = notification._bodyUrlHighlighter;
            if (highlighter && highlighter.actor && highlighter.actor.clutter_text)
                return highlighter.actor.clutter_text.text || "";
        } catch (e) { /* body stays empty */ }
        return "";
    }

    _recordNotification(source, notification, appName, appId, key, suppressed) {
        const title = notification.title || "";
        const body = this._notificationBody(notification);
        const seen = Logic.seenNotificationAction(
            this._seenNotifications, notification, this._entries);
        if (seen.action === "tombstone") {
            // The entry was deleted or pruned while the live
            // notification still exists: a replaces-id update must
            // not resurrect it or duplicate the seen record.
            return;
        }
        if (seen.action === "update") {
            // Same notification object updated (replaces-id): refresh entry.
            const entry = this._entries.find(e => e.id === seen.entryId);
            entry.title = Logic.sanitizeTitle(title);
            entry.body = Logic.sanitizeBody(body);
            entry.time = Date.now();
            entry.read = false;
            entry.suppressed = suppressed;
            this._collapsedGroups.delete(key);
            this._afterEntriesChanged();
            return;
        }
        const fields = {
            appKey: key,
            appId: appId,
            appName: appName,
            title: title,
            body: body,
            urgency: notification.urgency,
            suppressed: suppressed
        };
        // Identical repeats inside five minutes (phone reconnect
        // status) merge into the newest entry with a count;
        // critical notifications never merge.
        const merged = Logic.mergeDuplicateNotification(
            this._entries, fields, Date.now());
        const entry = merged || Logic.makeEntry(fields, Date.now());
        if (!merged)
            this._entries.unshift(entry);
        // A collapsed group opens for a new arrival so the entry
        // never hides.
        this._collapsedGroups.delete(key);
        this._seenNotifications.push({ notification: notification, entryId: entry.id });
        if (this._seenNotifications.length > 100)
            this._seenNotifications.splice(0, this._seenNotifications.length - 100);
        this._entries = Logic.pruneEntries(
            this._entries, Date.now(), this.retentionDays, this._sessionStart);
        this._afterEntriesChanged();
    }

    // Fallback / completion path: fires after the banner hides.
    _onAppletUpdate(notification) {
        try {
            const seen = this._seenNotifications.some(s => s.notification === notification);
            if (!seen && !notification._destroyed &&
                this._displayNotificationsEnabled() &&
                !(this.ignoreTransientNotifications && notification.isTransient)) {
                const source = notification.source;
                const appName = (source && source.title) || _("Unknown");
                const appId = this._sourceAppId(source);
                if (this._isAppEnabled(source))
                    this._recordNotification(source, notification, appName, appId,
                        Logic.appKey(appId, appName), false);
            }
            // We keep our own copy; release the live notification object.
            // This is why ZsCenter replaces the stock notifications applet.
            if (!notification._destroyed)
                notification.destroy(MessageTray.NotificationDestroyedReason.DISMISSED);
        } catch (e) { /* never break the tray */ }
    }

    _afterEntriesChanged() {
        this._updatePanel();
        if (this.menu.isOpen)
            this._refreshList();
        this._scheduleSave();
    }

    // ---------- panel icon ----------

    _updatePanel() {
        if (this._destroyed)
            return;
        const unread = Logic.unreadCount(this._entries);
        const dnd = this._dndActive();
        this.set_applet_icon_symbolic_name(dnd ? "zscenter-dnd" : "zscenter");
        // While the menu is open the count label must not change size:
        // a moving applet actor turns clicks into outside clicks.
        // The close handler refreshes it.
        if (!this.menu || !this.menu.isOpen)
            this.set_applet_label(
                this.showNotificationCount && unread > 0
                    ? Logic.formatCount(unread) : "");
        let tooltip = _("ZsCenter");
        if (unread > 0)
            tooltip += " — " + unread + " " + _("unread");
        if (dnd)
            tooltip += " — " + _("Do Not Disturb on");
        this.set_applet_tooltip(tooltip);
    }

    on_applet_clicked(event) {
        if (this.menu)
            this.menu.toggle();
    }

    on_applet_added_to_panel() {
        MessageTray.extensionsHandlingNotifications++;
    }

    on_applet_removed_from_panel() {
        this._destroyed = true;
        this._cancelBannerTimers();
        this._removeSuppressionWrapper();
        for (const name of ["zscenter-open", "zscenter-dnd"]) {
            try { Main.keybindingManager.removeXletHotKey(this, name); }
            catch (e) { /* ignore */ }
        }
        MessageTray.extensionsHandlingNotifications--;
        if (this.signals)
            this.signals.disconnectAllSignals();
        for (const id of [this._saveTimeoutId, this._dndTimeoutId, this._pruneTimeoutId]) {
            if (id)
                Mainloop.source_remove(id);
        }
        this._saveState();
        for (const control of [this._wifi, this._bluetooth, this._nightLight,
                               this._volume, this._brightness]) {
            if (control && control.destroy) {
                try { control.destroy(); } catch (e) { /* ignore */ }
            }
        }
        try {
            if (this.menuManager && this.menu)
                this.menuManager.removeMenu(this.menu);
            if (this.menu)
                this.menu.destroy();
        } catch (e) { /* ignore */ }
        try {
            if (this.settings)
                this.settings.finalize();
        } catch (e) { /* ignore */ }
    }

    _setKeybindings() {
        // Remove before re-adding and isolate failures: a shortcut
        // conflict must never take the applet down.
        for (const [name, binding, action] of [
            ["zscenter-open", this.keyOpen, () => { if (this.menu) this.menu.toggle(); }],
            ["zscenter-dnd", this.keyDnd, () => this._toggleDnd()]
        ]) {
            try {
                Main.keybindingManager.removeXletHotKey(this, name);
            } catch (e) { /* not registered yet */ }
            try {
                if (binding)
                    Main.keybindingManager.addXletHotKey(this, name, binding, action);
            } catch (e) { /* conflicting shortcut: applet keeps working */ }
        }
    }

    // ---------- menu UI ----------

    _languageChanged() {
        // Persist an explicit choice in our own state as well as in
        // the Cinnamon settings file, and clear it when the user
        // goes back to Auto. An explicit choice is recorded even
        // when the initial settings bind fires before _ready, so a
        // settings file that still says "hu" re-seeds the saved
        // choice; only an Auto seen after _ready (a real user
        // change) may clear it, never the initial bind. The save
        // is immediate, not debounced: choosing a language and
        // logging out within the debounce window used to lose it.
        if (this.language === "hu" || this.language === "en") {
            this._savedLanguage = this.language;
            this._saveState();
        } else if (this._ready) {
            this._savedLanguage = null;
            this._saveState();
        }
        const resolved = Logic.resolveLanguage(this.language,
            GLib.get_language_names(), this._savedLanguage);
        if (resolved === currentLanguage || !this.menu)
            return;
        currentLanguage = resolved;
        // Rebuild the menu so every label picks up the new language;
        // history, DND and control state live outside the actors.
        this._buildMenu();
        this._refreshTiles();
        this._refreshDndEditor();
        this._refreshList();
        this._updatePanel();
    }

    _buildMenu() {
        if (this._menuRoot) {
            this.menu.box.remove_actor(this._menuRoot);
            this._menuRoot.destroy();
            this._menuRoot = null;
        }
        const root = new St.BoxLayout({ vertical: true, style_class: "zscenter-root" });
        this._menuRoot = root;
        this.menu.addActor(root);

        // Control center tiles, two per row.
        this._tiles = {};
        const tileDefs = [
            ["wifi", "xsi-network-wireless-symbolic", _("Wi-Fi"), () => this._toggleWifi()],
            ["bluetooth", "xsi-bluetooth-symbolic", _("Bluetooth"), () => this._toggleBluetooth()],
            ["dnd", "zscenter-dnd", _("Do Not Disturb"), () => this._toggleDnd()],
            ["nightlight", "xsi-night-light-symbolic", _("Night Light"), () => this._toggleNightLight()],
            // xsi-airplane-symbolic is the name in the XApp symbolic
            // icon set; xsi-airplane-mode-symbolic does not exist
            // there, so the badge stayed empty.
            ["airplane", "xsi-airplane-symbolic", _("Airplane Mode"), () => this._toggleAirplane()]
        ];
        this._tileRows = [];
        for (let i = 0; i < tileDefs.length; i += 2) {
            const row = new St.BoxLayout({ style_class: "zscenter-tile-row", x_expand: true });
            const pair = tileDefs.slice(i, i + 2);
            for (const [key, icon, title, action] of pair) {
                const tile = this._makeTile(icon, title, action);
                this._tiles[key] = tile;
                row.add_actor(tile.button);
            }
            if (pair.length === 1) {
                // Odd tile out (airplane mode): keep it half width,
                // level with the tiles above, instead of full width.
                const spacer = new St.Bin({ x_expand: true });
                row.add_actor(spacer);
            }
            root.add_actor(row);
            this._tileRows.push(row);
        }

        // DND quick durations: one row of four equal buttons
        // (4 x 100px + 3 x 8px spacing = 424px), active state
        // shown on the buttons themselves. The old
        // two rows had uneven button sizes because of the label.
        const dndRow = new St.BoxLayout({
            style_class: "zscenter-dnd-row zscenter-dnd-quick-row",
            x_expand: true
        });
        const makeQuick = (label, action) => {
            const button = this._makeSmallButton(label, action);
            button.add_style_class_name("zscenter-dnd-quick-button");
            dndRow.add_actor(button);
            return button;
        };
        this._dndButtons = {
            hour: makeQuick(_("1 hour"),
                () => this._setDndUntil(Date.now() + 60 * 60 * 1000, "hour")),
            tonight: makeQuick(_("Until tonight"),
                () => this._setDndUntil(Logic.endOfToday(Date.now()), "tonight")),
            off: makeQuick(_("Off"), () => this._turnOffDnd()),
            schedule: makeQuick(_("Schedule…"), () => {
                this._dndEditorOpen = !this._dndEditorOpen;
                this._resizeList();
                this._refreshDndEditor();
            })
        };
        root.add_actor(dndRow);

        // Critical bypass toggle, always visible in the DND section.
        // Same setting as in the settings window; both stay in sync.
        const criticalRow = new St.BoxLayout({ style_class: "zscenter-dnd-row", x_expand: true });
        const criticalLabel = new St.Label({
            text: _("Allow critical notifications"),
            style_class: "zscenter-small-label zscenter-critical-label",
            y_align: Clutter.ActorAlign.CENTER, x_expand: true
        });
        criticalLabel.clutter_text.line_wrap = true;
        criticalRow.add_actor(criticalLabel);
        this._criticalToggle = this._makeSmallButton("", () => this._toggleCriticalBypass());
        this._setAccessible(this._criticalToggle, _("Allow critical notifications"));
        criticalRow.add_actor(this._criticalToggle);
        root.add_actor(criticalRow);

        // Full schedule editor (collapsed until "Schedule…" is
        // pressed). Open state survives a menu rebuild, e.g. a
        // language change.
        this._dndEditor = new St.BoxLayout({
            vertical: true, style_class: "zscenter-dnd-editor", x_expand: true
        });
        const scheduleRow = new St.BoxLayout({ style_class: "zscenter-dnd-row" });
        const scheduleLabel = new St.Label({
            text: _("Schedule"), style_class: "zscenter-small-label",
            y_align: Clutter.ActorAlign.CENTER, x_expand: true
        });
        scheduleRow.add_actor(scheduleLabel);
        this._scheduleToggle = this._makeSmallButton("", () => this._toggleScheduleEnabled());
        this._setAccessible(this._scheduleToggle, _("Schedule"));
        scheduleRow.add_actor(this._scheduleToggle);
        this._dndEditor.add_actor(scheduleRow);

        this._scheduleStartEntry = this._makeTimeRow(_("Start"), "start");
        this._scheduleEndEntry = this._makeTimeRow(_("End"), "end");

        const daysRow = new St.BoxLayout({ style_class: "zscenter-days-row" });
        const dayLabels = [_("Mo"), _("Tu"), _("We"), _("Th"), _("Fr"), _("Sa"), _("Su")];
        this._dayButtons = dayLabels.map((label, index) => {
            const day = index + 1;
            const button = this._makeSmallButton(label, () => this._toggleScheduleDay(day));
            button.add_style_class_name("zscenter-day-button");
            button.x_expand = true;
            daysRow.add_actor(button);
            return button;
        });
        this._dndEditor.add_actor(daysRow);

        this._dndEditorMessage = new St.Label({
            text: "", style_class: "zscenter-dnd-message"
        });
        this._dndEditorMessage.clutter_text.line_wrap = true;
        this._dndEditor.add_actor(this._dndEditorMessage);
        root.add_actor(this._dndEditor);

        // Sliders in their own card, labelled; an unavailable control
        // shows a greyed row instead of vanishing silently.
        const sliderCard = new St.BoxLayout({
            vertical: true, style_class: "zscenter-card zscenter-slider-card", x_expand: true
        });
        this._volumeSlider = new PopupMenu.PopupSliderMenuItem(0);
        this._volumeSlider.connect("value-changed", (slider, value) => {
            if (!this._updatingSliders && this._volume)
                this._volume.setValue(value);
        });
        this._volumeRow = this._makeSliderRow(
            "xsi-audio-volume-high-symbolic", _("Volume"), this._volumeSlider);
        sliderCard.add_actor(this._volumeRow.row);
        this._volumeUnavailableRow = this._makeUnavailableRow(
            "xsi-audio-volume-high-symbolic", _("Volume unavailable"));
        sliderCard.add_actor(this._volumeUnavailableRow);
        this._brightnessSlider = new PopupMenu.PopupSliderMenuItem(0);
        this._brightnessSlider.connect("value-changed", (slider, value) => {
            if (!this._updatingSliders && this._brightness)
                this._brightness.setValue(value);
        });
        this._brightnessRow = this._makeSliderRow(
            "xsi-display-brightness-symbolic", _("Brightness"), this._brightnessSlider);
        sliderCard.add_actor(this._brightnessRow.row);
        this._brightnessUnavailableRow = this._makeUnavailableRow(
            "xsi-display-brightness-symbolic", _("Brightness unavailable"));
        sliderCard.add_actor(this._brightnessUnavailableRow);
        this._sliderCard = sliderCard;
        root.add_actor(sliderCard);

        // Search + clear all.
        const searchRow = new St.BoxLayout({ style_class: "zscenter-search-row", x_expand: true });
        this._searchEntry = new St.Entry({
            style_class: "zscenter-search",
            hint_text: _("Search notifications…"),
            can_focus: true,
            x_expand: true
        });
        // Search text survives a menu rebuild (language change).
        if (this._searchQuery)
            this._searchEntry.set_text(this._searchQuery);
        this._searchEntry.clutter_text.connect("text-changed", () => {
            this._searchQuery = this._searchEntry.get_text();
            this._refreshList();
        });
        searchRow.add_actor(this._searchEntry);
        // While searching, clear deletes only the shown entries
        // and says so.
        this._clearButton = this._makeSmallButton(_("Clear all"), () => {
            if (this._searchQuery) {
                const visibleIds = Logic.searchEntries(
                    this._entries, this._searchQuery).map(e => e.id);
                this._entries = Logic.removeEntriesByIds(this._entries, visibleIds);
            } else {
                this._entries = [];
            }
            this._afterEntriesChanged();
            this._refreshList();
        });
        searchRow.add_actor(this._clearButton);
        this._searchRow = searchRow;
        root.add_actor(searchRow);

        const muteLegend = new St.Label({
            text: _("Quiet: no banner, kept in history · Off: discarded completely"),
            style_class: "zscenter-small-label zscenter-mute-legend",
            x_expand: true, x_align: Clutter.ActorAlign.FILL
        });
        muteLegend.clutter_text.line_wrap = true;
        this._muteLegend = muteLegend;
        root.add_actor(muteLegend);

        // Notification list.
        this._listScroll = new St.ScrollView({
            style_class: "zscenter-list-scroll",
            hscrollbar_policy: St.PolicyType.NEVER, x_expand: true,
            vscrollbar_policy: St.PolicyType.AUTOMATIC
        });
        this._listBox = new St.BoxLayout({ vertical: true, style_class: "zscenter-list", x_expand: true });
        this._listScroll.add_actor(this._listBox);
        root.add_actor(this._listScroll);
        this._resizeList();
    }

    // Panel height follows the monitor and the editor state, fixed
    // for that state so the panel does not wander while searching.
    // Logic.panelLayout charges the measured chrome, the menu
    // actor padding/border and a safety margin against the screen
    // height minus the panel height; on short screens it compacts
    // spacing and, as a last resort, hides the history rows and
    // slider card so tiles and the editor are never clipped
    // (0.3.1 live: editor open at 1080p clipped the first tile row).
    _resizeList() {
        if (!this._listScroll || this._destroyed)
            return;
        let monitorHeight = null;
        try {
            const monitor = Main.layoutManager.findMonitorForActor(this.actor) ||
                Main.layoutManager.primaryMonitor;
            if (monitor)
                monitorHeight = monitor.height;
        } catch (e) { /* Logic falls back to 1080 */ }
        const layout = Logic.panelLayout(
            monitorHeight, !!this._dndEditorOpen, this._zsPanelHeightPx);
        try {
            if (this._menuRoot) {
                if (layout.compact)
                    this._menuRoot.add_style_class_name("zscenter-compact");
                else
                    this._menuRoot.remove_style_class_name("zscenter-compact");
            }
            if (this._searchRow)
                this._searchRow.visible = !layout.hideHistory;
            if (this._muteLegend)
                this._muteLegend.visible = !layout.hideHistory;
            if (this._sliderCard)
                this._sliderCard.visible = !layout.hideSliders;
            this._listScroll.visible = !layout.hideHistory;
            this._listScroll.set_style(
                "min-height: " + layout.listHeight + "px; max-height: " +
                layout.listHeight + "px;");
        } catch (e) { /* CSS bounds still apply */ }
    }

    _makeTile(iconName, title, action) {
        // Native look, phone-style layout: circular icon badge on the
        // left, name and state stacked next to it.
        const content = new St.BoxLayout({
            style_class: "zscenter-tile-content",
            x_expand: true, x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.CENTER, y_expand: false
        });
        const icon = new St.Icon({
            icon_name: iconName, icon_type: St.IconType.SYMBOLIC, icon_size: 20,
            style_class: "zscenter-tile-icon",
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: false, y_expand: false
        });
        // St.Bin aligns its child with St.Align, not
        // Clutter.ActorAlign; passing the Clutter enum (CENTER=2)
        // was read as St.Align.END and pushed the icon to the
        // badge edge (0.2.1 live screenshot).
        const badge = new St.Bin({
            child: icon, style_class: "zscenter-tile-badge",
            x_align: St.Align.MIDDLE, y_align: St.Align.MIDDLE,
            x_fill: false, y_fill: false,
            y_expand: false
        });
        const labels = new St.BoxLayout({
            vertical: true, style_class: "zscenter-tile-labels",
            y_align: Clutter.ActorAlign.CENTER, y_expand: false,
            x_expand: true, x_align: Clutter.ActorAlign.START
        });
        const titleLabel = new St.Label({
            text: title, style_class: "zscenter-tile-title",
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER, y_expand: false
        });
        titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        const subtitleLabel = new St.Label({
            text: "", style_class: "zscenter-tile-subtitle",
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER, y_expand: false
        });
        subtitleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        labels.add_actor(titleLabel);
        labels.add_actor(subtitleLabel);
        content.add_actor(badge);
        content.add_actor(labels);
        const button = new St.Button({
            style_class: "zscenter-tile", child: content, can_focus: true, x_expand: true
        });
        button.connect("clicked", () => {
            try { action(); } catch (e) { /* tile failures stay local */ }
        });
        return { button, badge, icon, titleLabel, subtitleLabel, title: title };
    }

    _makeSmallButton(label, action) {
        const button = new St.Button({
            label: label, style_class: "zscenter-small-button", can_focus: true
        });
        button.connect("clicked", () => {
            try { action(); } catch (e) { /* ignore */ }
        });
        return button;
    }

    // One schedule time row: label, -15 / +15 steppers and a HH:MM entry.
    // Invalid input is rejected with a message and the old value restored.
    _makeTimeRow(labelText, which) {
        const row = new St.BoxLayout({ style_class: "zscenter-dnd-row" });
        const label = new St.Label({
            text: labelText, style_class: "zscenter-small-label",
            y_align: Clutter.ActorAlign.CENTER, x_expand: true
        });
        row.add_actor(label);
        const earlier = this._makeSmallButton("−15", () => this._stepScheduleTime(which, -15));
        this._setAccessible(earlier, _("15 minutes earlier"));
        row.add_actor(earlier);
        const entry = new St.Entry({
            style_class: "zscenter-time-entry", can_focus: true, hint_text: "22:00"
        });
        entry.clutter_text.connect("activate", () => this._commitScheduleTime(which, entry));
        entry.clutter_text.connect("key-focus-out", () => {
            const current = which === "start" ? this.dndScheduleStart : this.dndScheduleEnd;
            if (entry.get_text() !== current)
                this._commitScheduleTime(which, entry);
        });
        row.add_actor(entry);
        const later = this._makeSmallButton("+15", () => this._stepScheduleTime(which, 15));
        this._setAccessible(later, _("15 minutes later"));
        row.add_actor(later);
        this._dndEditor.add_actor(row);
        return entry;
    }

    _setToggleButton(button, active) {
        if (!button)
            return;
        button.set_label(active ? _("On") : _("Off"));
        button.set_style_class_name(
            "zscenter-small-button" + (active ? " zscenter-toggle-active" : ""));
    }

    // Reflect the current settings in the DND section. Called on menu
    // open, on every DND change and when a setting changes elsewhere
    // (settings window), so panel and settings never disagree.
    _refreshDndEditor() {
        if (!this._dndEditor || this._destroyed)
            return;
        this._dndEditor.visible = !!this._dndEditorOpen;
        this._setToggleButton(this._criticalToggle, !!this.criticalBypassesDnd);
        this._setToggleButton(this._scheduleToggle, !!this.dndScheduleEnabled);
        for (const [entry, value] of [
            [this._scheduleStartEntry, this.dndScheduleStart],
            [this._scheduleEndEntry, this.dndScheduleEnd]
        ]) {
            if (!entry)
                continue;
            let focused = false;
            try { focused = entry.clutter_text.has_key_focus(); } catch (e) { /* ignore */ }
            if (!focused && entry.get_text() !== value)
                entry.set_text(value || "");
        }
        const days = Logic.parseDays(this.dndScheduleDays);
        (this._dayButtons || []).forEach((button, index) => {
            const active = days.includes(index + 1);
            button.set_style_class_name(
                "zscenter-small-button zscenter-day-button" +
                (active ? " zscenter-toggle-active" : ""));
        });
        if (!this._dndEditorHasError && this._dndEditorMessage) {
            const problem = Logic.scheduleProblem(this._dndConfig().schedule);
            this._dndEditorMessage.set_text(
                problem === "time" ? _("Invalid schedule") + ": " +
                    _("Start and end must differ") :
                problem === "days" ? _("Invalid schedule") + ": " +
                    _("Select at least one day") :
                Logic.isOvernightRange(this.dndScheduleStart, this.dndScheduleEnd)
                    ? _("Overnight: belongs to the start day") : "");
        }
        this._refreshDndButtons(
            Logic.dndState(this._dndConfig(), Date.now()),
            Logic.scheduleProblem(this._dndConfig().schedule));
    }

    _setTile(key, active, subtitle, available) {
        const tile = this._tiles[key];
        if (!tile)
            return;
        tile.button.visible = available !== "hidden";
        tile.button.reactive = available !== false;
        tile.button.can_focus = available !== false;
        tile.button.set_style_class_name(
            "zscenter-tile" + (active ? " zscenter-tile-active" : "") +
            (available === false ? " zscenter-tile-disabled" : ""));
        if (tile.badge)
            tile.badge.set_style_class_name(
                "zscenter-tile-badge" + (active ? " zscenter-tile-badge-active" : ""));
        tile.subtitleLabel.set_text(subtitle || "");
        // Full subtitle in tooltip/accessible name: long SSIDs and
        // device names ellipsize on the tile itself.
        const full = tile.title + (subtitle ? " — " + subtitle : "");
        try { tile.button.tooltip_text = full; } catch (e) { /* optional */ }
        this._setAccessible(tile.button, full);
    }

    _flashDndSubtitle(text) {
        if (!this._tiles || this._destroyed)
            return;
        this._setTile("dnd", this._dndActive(), text, true);
        Mainloop.timeout_add(2000, () => {
            if (!this._destroyed)
                this._refreshTiles();
            return false;
        });
    }

    // Active state on the DND quick buttons and the Schedule
    // button (editor open, schedule enabled or invalid).
    _refreshDndButtons(dndState, scheduleProblem) {
        if (!this._dndButtons)
            return;
        const untilActive = !!(this._dndUntil && Date.now() < this._dndUntil);
        const states = {
            hour: untilActive && this._dndUntilKind === "hour",
            tonight: untilActive && this._dndUntilKind === "tonight",
            off: !dndState.active,
            schedule: !!this._dndEditorOpen || !!this.dndScheduleEnabled ||
                !!scheduleProblem
        };
        for (const key of Object.keys(states)) {
            const button = this._dndButtons[key];
            if (button)
                button.set_style_class_name(
                    "zscenter-small-button zscenter-dnd-quick-button" +
                    (states[key] ? " zscenter-toggle-active" : ""));
        }
    }

    _refreshTiles() {
        if (!this._tiles || this._destroyed)
            return;
        const wifi = this._wifi || {};
        const bt = this._bluetooth || {};
        // Stale airplane state: a radio back on outside airplane
        // restore clears the saved state, except during the short
        // transition right after the airplane tile was pressed.
        if (this._airplaneSaved &&
            Date.now() >= this._airplaneTransitionUntil &&
            !wifi.pending && !bt.pending) {
            const cleared = Logic.clearStaleAirplaneSaved(
                { wifi: wifi.available ? !!wifi.enabled : null,
                  bluetooth: bt.available ? !!bt.enabled : null },
                this._airplaneSaved);
            if (!cleared) {
                this._airplaneSaved = null;
                this._scheduleSave();
            }
        }
        this._setTile("wifi", !!wifi.enabled,
            wifi.pending ? _("Switching…") :
            wifi.error ? _("Error") :
            !wifi.available ? _("Unavailable") :
            !wifi.hardwareEnabled ? _("Disabled by hardware") :
            wifi.enabled ? (wifi.networkName || _("On")) : _("Off"),
            !!(wifi.available || wifi.error));
        this._setTile("bluetooth", !!bt.enabled,
            bt.pending ? _("Switching…") :
            bt.error ? _("Error") :
            !bt.available ? _("Unavailable") :
            bt.enabled ? (bt.connectedName || _("On")) : _("Off"),
            !!(bt.available || bt.error));
        const dnd = Logic.dndState(this._dndConfig(), Date.now());
        const scheduleProblem = Logic.scheduleProblem(this._dndConfig().schedule);
        let dndSubtitle = _("Off");
        let dndSubtitleShort = null;
        if (scheduleProblem && !dnd.active) {
            // Invalid schedule from the settings window: shown on
            // the tile instead of dying silently.
            dndSubtitle = _("Invalid schedule");
        } else if (dnd.active && dnd.reason === "until") {
            const untilTime = new Date(dnd.until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
            dndSubtitle = _("Until") + " " + untilTime;
            dndSubtitleShort = "→" + untilTime;
        } else if (dnd.active && dnd.reason === "schedule") {
            dndSubtitle = this.dndScheduleStart + "–" + this.dndScheduleEnd;
            dndSubtitleShort = Logic.shortTimeRange(
                this.dndScheduleStart, this.dndScheduleEnd);
        } else if (dnd.active) {
            dndSubtitle = _("On");
        } else if (this.dndScheduleEnabled) {
            // Times alone: "Schedule 22:00–07:00" plus the history
            // note never fit the tile.
            dndSubtitle = this.dndScheduleStart + "–" + this.dndScheduleEnd;
            dndSubtitleShort = Logic.shortTimeRange(
                this.dndScheduleStart, this.dndScheduleEnd);
        }
        if (!this._suppressionActive)
            dndSubtitle = (dndSubtitleShort || dndSubtitle) +
                " · " + _("history");
        this._setTile("dnd", dnd.active, dndSubtitle, true);
        this._refreshDndButtons(dnd, scheduleProblem);
        const night = this._nightLight || {};
        const nightInfo = Logic.nightLightInfo(night);
        let nightSubtitle = _("Off");
        if (!night.available)
            nightSubtitle = _("Unavailable");
        else if (nightInfo.kind === "auto")
            nightSubtitle = _("On") + " · " + _("from sunset");
        else if (nightInfo.kind === "manual")
            nightSubtitle = _("On") + " · " + nightInfo.from + "–" + nightInfo.to;
        this._setTile("nightlight", !!night.enabled, nightSubtitle,
            !!night.available);
        const airplane = Logic.isAirplaneOn(
            { wifi: wifi.available ? !!wifi.enabled : null,
              bluetooth: bt.available ? !!bt.enabled : null },
            this._airplaneSaved);
        this._setTile("airplane", airplane,
            (wifi.pending || bt.pending) ? _("Switching…") :
            (wifi.error || bt.error) ? _("Error") :
            airplane ? _("On") : _("Off"),
            !!(wifi.available || bt.available || wifi.error || bt.error));
        this._refreshSliders();
    }

    _makeSliderRow(iconName, labelText, slider) {
        const row = new St.BoxLayout({ style_class: "zscenter-slider-row", x_expand: true });
        const icon = new St.Icon({
            icon_name: iconName, icon_type: St.IconType.SYMBOLIC, icon_size: 16,
            style_class: "zscenter-slider-icon", y_align: Clutter.ActorAlign.CENTER
        });
        const label = new St.Label({
            text: labelText, style_class: "zscenter-slider-label",
            y_align: Clutter.ActorAlign.CENTER
        });
        // Drop the stock menu-item padding/margin and the drawing
        // area's 15em min-width (stylesheet .zscenter-slider-
        // control): the row provides the spacing, and a theme
        // minimum must never force the panel wider than its root.
        try { slider.actor.add_style_class_name("zscenter-slider-control"); }
        catch (e) { /* stylesheet still bounds the row */ }
        slider.actor.x_expand = true;
        slider.actor.y_align = Clutter.ActorAlign.CENTER;
        row.add_actor(icon);
        row.add_actor(label);
        row.add_actor(slider.actor);
        return { row };
    }

    _makeUnavailableRow(iconName, labelText) {
        const row = new St.BoxLayout({
            style_class: "zscenter-slider-row zscenter-slider-unavailable"
        });
        const icon = new St.Icon({
            icon_name: iconName, icon_type: St.IconType.SYMBOLIC, icon_size: 16,
            style_class: "zscenter-slider-icon", y_align: Clutter.ActorAlign.CENTER
        });
        const label = new St.Label({
            text: labelText, style_class: "zscenter-slider-label",
            y_align: Clutter.ActorAlign.CENTER
        });
        row.add_actor(icon);
        row.add_actor(label);
        return row;
    }

    _refreshSliders() {
        if (!this._volumeSlider || this._destroyed)
            return;
        // No brightness re-read here: it happens once on menu open.
        // Re-reading from the slider refresh recursed through
        // onChange with synchronous sysfs reads and froze the
        // desktop while dragging (0.2.1).
        const rows = Logic.sliderRowState(
            !!(this._volume && this._volume.available),
            !!(this._brightness && this._brightness.available));
        this._updatingSliders = true;
        try {
            this._volumeRow.row.visible = rows.volume === "slider";
            this._volumeUnavailableRow.visible = rows.volume === "unavailable";
            if (rows.volume === "slider" &&
                Math.abs(this._volumeSlider.value - this._volume.value) > 0.001)
                this._volumeSlider.setValue(this._volume.value);
            this._brightnessRow.row.visible = rows.brightness === "slider";
            this._brightnessUnavailableRow.visible = rows.brightness === "unavailable";
            if (rows.brightness === "slider" &&
                Math.abs(this._brightnessSlider.value - this._brightness.value) > 0.001)
                this._brightnessSlider.setValue(this._brightness.value);
        } finally {
            this._updatingSliders = false;
        }
    }

    // ---------- tile actions ----------

    // Radio tiles toggle from a fresh live read, never from the
    // cached tile state: negating a stale cache sent the wrong
    // state repeatedly and the tile could not recover.
    _toggleWifi() {
        if (!this._wifi || this._wifi.pending)
            return;
        if (!this._wifi.available) {
            this._wifi.refresh();
            this._refreshTiles();
            return;
        }
        const fresh = this._wifi.readEnabled();
        if (fresh === null) {
            this._wifi.refresh();
            this._refreshTiles();
            return;
        }
        this._wifi.setEnabled(!fresh);
    }

    _toggleBluetooth() {
        if (!this._bluetooth || this._bluetooth.pending)
            return;
        if (!this._bluetooth.available) {
            this._bluetooth.refresh();
            this._refreshTiles();
            return;
        }
        const fresh = this._bluetooth.readEnabled();
        if (fresh === null) {
            this._bluetooth.refresh();
            this._refreshTiles();
            return;
        }
        this._bluetooth.setEnabled(!fresh);
    }

    _toggleNightLight() {
        if (this._nightLight && this._nightLight.available)
            this._nightLight.setEnabled(!this._nightLight.enabled);
    }

    _toggleAirplane() {
        if ((this._wifi && this._wifi.pending) ||
            (this._bluetooth && this._bluetooth.pending))
            return;
        // Unavailable radio = unknown state (null): saved as
        // unknown on the way in, never overwritten on restore.
        const current = {
            wifi: this._wifi && this._wifi.available
                ? this._wifi.readEnabled() : null,
            bluetooth: this._bluetooth && this._bluetooth.available
                ? this._bluetooth.readEnabled() : null
        };
        const result = Logic.airplaneToggle(current, this._airplaneSaved);
        this._airplaneSaved = result.save;
        this._airplaneTransitionUntil = Date.now() + 3000;
        if (this._wifi && this._wifi.available && result.set.wifi !== null)
            this._wifi.setEnabled(result.set.wifi);
        if (this._bluetooth && this._bluetooth.available &&
            result.set.bluetooth !== null)
            this._bluetooth.setEnabled(result.set.bluetooth);
        this._scheduleSave();
        this._refreshTiles();
        Mainloop.timeout_add(3200, () => {
            if (!this._destroyed)
                this._refreshTiles();
            return false;
        });
    }

    // ---------- per-app muting ----------

    _toggleQuietApp(key) {
        const index = this._quietApps.indexOf(key);
        if (index >= 0)
            this._quietApps.splice(index, 1);
        else
            this._quietApps.push(key);
        this._scheduleSave();
        this._refreshList();
    }

    _isAppOff(appId) {
        const settingsId = Logic.appSettingsId(appId);
        if (!settingsId)
            return false;
        try {
            if (!this._appSettingsCache[settingsId]) {
                this._appSettingsCache[settingsId] = new Gio.Settings({
                    schema_id: "org.cinnamon.desktop.notifications.application",
                    path: "/org/cinnamon/desktop/notifications/application/" + settingsId + "/"
                });
            }
            return !this._appSettingsCache[settingsId].get_boolean("enabled");
        } catch (e) {
            return false;
        }
    }

    _toggleAppOff(appId) {
        const settingsId = Logic.appSettingsId(appId);
        if (!settingsId)
            return;
        try {
            if (!this._appSettingsCache[settingsId]) {
                this._appSettingsCache[settingsId] = new Gio.Settings({
                    schema_id: "org.cinnamon.desktop.notifications.application",
                    path: "/org/cinnamon/desktop/notifications/application/" + settingsId + "/"
                });
            }
            const settings = this._appSettingsCache[settingsId];
            settings.set_boolean("enabled", !settings.get_boolean("enabled"));
        } catch (e) { /* tile stays as-is */ }
        this._refreshList();
    }

    // ---------- notification list ----------

    _refreshList() {
        if (!this._listBox || this._destroyed)
            return;
        this._listBox.destroy_all_children();
        if (this._clearButton)
            this._clearButton.set_label(
                this._searchQuery ? _("Clear shown") : _("Clear all"));
        const visible = Logic.searchEntries(this._entries, this._searchQuery);
        if (visible.length === 0) {
            const empty = new St.Label({
                text: this._searchQuery ? _("No matching notifications") : _("No notifications"),
                style_class: "zscenter-empty",
                x_expand: true, x_align: Clutter.ActorAlign.FILL
            });
            empty.clutter_text.line_alignment = Pango.Alignment.CENTER;
            this._listBox.add_actor(empty);
            return;
        }
        for (const group of Logic.groupEntries(visible))
            this._listBox.add_actor(this._makeGroup(group));
    }

    _makeGroup(group) {
        const box = new St.BoxLayout({ vertical: true, style_class: "zscenter-group", x_expand: true });
        const header = new St.BoxLayout({ style_class: "zscenter-group-header", x_expand: true });
        const collapsed = this._collapsedGroups.has(group.appKey);
        // Arrow, ellipsizing name and count are separate labels:
        // the name truncates first, the count never does, and the
        // title starts at the left margin instead of floating in
        // the middle of the button.
        const titleContent = new St.BoxLayout({
            x_expand: true, x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.CENTER
        });
        const arrowLabel = new St.Label({ text: collapsed ? "▸ " : "▾ " });
        const nameLabel = new St.Label({
            text: group.appName, style_class: "zscenter-group-name",
            x_expand: true, x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER
        });
        nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        const countLabel = new St.Label({
            text: " (" + Logic.formatCount(group.entries.length) + ")",
            style_class: "zscenter-group-count",
            y_align: Clutter.ActorAlign.CENTER
        });
        titleContent.add_actor(arrowLabel);
        titleContent.add_actor(nameLabel);
        titleContent.add_actor(countLabel);
        const titleButton = new St.Button({
            style_class: "zscenter-group-title", can_focus: true,
            x_expand: true, x_align: St.Align.START, x_fill: true,
            child: titleContent
        });
        this._setAccessible(titleButton,
            group.appName + " (" + group.entries.length + ")");
        titleButton.connect("clicked", () => {
            if (collapsed)
                this._collapsedGroups.delete(group.appKey);
            else
                this._collapsedGroups.add(group.appKey);
            this._refreshList();
        });
        header.add_actor(titleButton);

        const quiet = this._quietApps.includes(group.appKey);
        const quietButton = this._makeSmallButton(quiet ? _("Quiet ✓") : _("Quiet"),
            () => this._toggleQuietApp(group.appKey));
        quietButton.add_style_class_name("zscenter-group-toggle");
        this._setAccessible(quietButton,
            _("Quiet: no banner, but notifications are kept in history"));
        header.add_actor(quietButton);

        if (group.appId) {
            const off = this._isAppOff(group.appId);
            const offButton = this._makeSmallButton(off ? _("Off ✓") : _("Off"),
                () => this._toggleAppOff(group.appId));
            offButton.add_style_class_name("zscenter-group-toggle");
            this._setAccessible(offButton,
                _("Off: Cinnamon discards these notifications completely, nothing is kept"));
            header.add_actor(offButton);
        }

        const groupDelete = this._makeSmallButton("✕", () => {
            // Only the shown entries of the group: while searching
            // the group holds a filtered subset.
            this._entries = Logic.removeEntriesByIds(
                this._entries, group.entries.map(e => e.id));
            this._afterEntriesChanged();
            this._refreshList();
        });
        groupDelete.add_style_class_name("zscenter-group-delete");
        header.add_actor(groupDelete);
        box.add_actor(header);

        if (!collapsed) {
            for (const entry of group.entries)
                box.add_actor(this._makeEntryRow(entry));
        }
        return box;
    }

    _makeEntryRow(entry) {
        const row = new St.BoxLayout({ style_class: "zscenter-entry", x_expand: true });
        const time = new Date(entry.time).toLocaleString(
            currentLanguage === "hu" ? "hu-HU" : [], {
                month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"
            });
        // One wrapping markup label for title/body/meta. Three stacked
        // labels overlapped live (0.1.0 and 0.2.0): inside the scroll
        // view the box allocated less height than the labels painted,
        // and ellipsize forced single-line height negotiation. A
        // single label with line_wrap and no ellipsize sizes to its
        // content and cannot overlap itself; the body is truncated in
        // Logic.entryCardMarkup so the card stays bounded.
        const label = new St.Label({
            style_class: "zscenter-entry-label", x_expand: true,
            y_align: Clutter.ActorAlign.START
        });
        label.clutter_text.line_wrap = true;
        label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        label.clutter_text.set_markup(Logic.entryCardMarkup(entry,
            time + (entry.suppressed ? " \u00b7 " + _("silenced") : "")));
        row.add_actor(label);
        const deleteButton = this._makeSmallButton("\u2715", () => {
            this._entries = Logic.removeEntry(this._entries, entry.id);
            this._afterEntriesChanged();
            this._refreshList();
        });
        deleteButton.y_align = Clutter.ActorAlign.START;
        deleteButton.y_expand = false;
        deleteButton.x_expand = false;
        row.add_actor(deleteButton);
        return row;
    }
}

// Last-resort applet: only used if the ZsCenter constructor
// itself throws despite the guarded stages. It opens a menu that
// says so instead of being a silent icon (0.2.8), and the real
// error is in the log with its stack.
class ZsCenterFallbackApplet extends Applet.TextIconApplet {
    constructor(orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        try {
            this.set_applet_icon_symbolic_name("zscenter");
            this.set_applet_tooltip("ZsCenter");
        } catch (e) { /* bare applet still loads */ }
        try {
            this.menuManager = new PopupMenu.PopupMenuManager(this);
            this.menu = new Applet.AppletPopupMenu(this, orientation);
            this.menuManager.addMenu(this.menu);
            const label = new St.Label({
                text: _("ZsCenter could not start fully. Details are in the Cinnamon log."),
                style_class: "zscenter-fallback-label"
            });
            label.clutter_text.line_wrap = true;
            this.menu.addActor(label);
        } catch (e) {
            logStageError("fallback menu", e);
            this.menu = null;
        }
    }

    on_applet_clicked(event) {
        if (this.menu)
            this.menu.toggle();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    try {
        return new ZsCenterApplet(metadata, orientation, panelHeight, instanceId);
    } catch (e) {
        logStageError("constructor", e);
        return new ZsCenterFallbackApplet(
            orientation, panelHeight, instanceId);
    }
}
