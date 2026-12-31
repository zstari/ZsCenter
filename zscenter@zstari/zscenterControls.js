// ZsCenter control-center backends.
// Every control talks to the system through D-Bus or GSettings only:
// no shell commands, no polling. Each control reports through onChange
// and isolates its own failures: available=false greys out its tile,
// the rest of the applet keeps working.

const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;

function safe(fn) {
    try { return fn(); } catch (e) { return undefined; }
}

// Slider sends go through a coalescer (see zscenterLogic): at most
// one value per interval, latest wins, one call in flight, final
// value guaranteed. A drag must never flood D-Bus or the mixer.
function makeCoalescer(intervalMs, send, onWatchdog) {
    try {
        const Logic = imports.zscenterLogic.Logic;
        return Logic.createValueCoalescer({
            intervalMs: intervalMs,
            send: send,
            schedule: (delayMs, fn) => GLib.timeout_add(
                GLib.PRIORITY_DEFAULT, delayMs, () => { fn(); return false; }),
            cancel: id => safe(() => GLib.source_remove(id)),
            now: () => Date.now(),
            watchdogMs: 5000,
            onWatchdog: onWatchdog || null
        });
    } catch (e) {
        return null;
    }
}

// Radio switch failures are logged by control name only: no device
// names, network names or notification text ever reach the log.
function logRadioError(name) {
    try { global.logError("ZsCenter: " + name + " switch failed"); }
    catch (e) { /* logging must never break the applet */ }
}

function variantBool(value) {
    try {
        if (value && typeof value.deep_unpack === "function")
            return !!value.deep_unpack();
        if (value && typeof value.unpack === "function")
            return !!value.unpack();
    } catch (e) { /* fall through */ }
    return typeof value === "boolean" ? value : null;
}

// ---- Wi-Fi (NetworkManager GI library, same as the stock network applet) ----
// Switching reads the live radio state first, locks while a switch
// is pending, and verifies the result: a tile must never negate a
// stale cached value and then stay stuck sending the wrong state.
// Failures show on the tile and in the log.
var WifiControl = class WifiControl {
    constructor(onChange) {
        this.onChange = onChange;
        this.available = false;
        this.enabled = false;
        this.hardwareEnabled = true;
        this.networkName = null;
        this.pending = false;
        this.error = false;
        this._pendingTarget = null;
        this._client = null;
        this._NM = null;
        this._connecting = false;
        this._connectAttempts = 0;
        this._verifyTimer = 0;
        this._retryTimer = 0;
        this._destroyed = false;
        this._cancellable = new Gio.Cancellable();
        this._signalIds = [];
        try {
            this._NM = imports.gi.NM;
            this._connectClient();
        } catch (e) {
            this.available = false;
            this.error = true;
        }
    }

    _connectClient() {
        if (this._destroyed || this._client || this._connecting || !this._NM)
            return;
        this._connecting = true;
        this._connectAttempts++;
        try {
            this._NM.Client.new_async(this._cancellable, (obj, result) => {
                this._connecting = false;
                if (this._destroyed)
                    return;
                try {
                    this._client = this._NM.Client.new_finish(result);
                } catch (e) {
                    this._client = null;
                    this.available = false;
                    this.error = true;
                    this.onChange();
                    this._scheduleRetry();
                    return;
                }
                this._connectAttempts = 0;
                this.error = false;
                const update = () => this._update();
                this._signalIds.push(this._client.connect("notify::wireless-enabled", update));
                this._signalIds.push(this._client.connect("notify::wireless-hardware-enabled", update));
                this._signalIds.push(this._client.connect("notify::active-connections", update));
                this._signalIds.push(this._client.connect("notify::state", update));
                this._update();
            });
        } catch (e) {
            this._connecting = false;
            this.available = false;
            this.error = true;
            this._scheduleRetry();
        }
    }

    _scheduleRetry() {
        if (this._destroyed || this._retryTimer || this._connectAttempts >= 3)
            return;
        this._retryTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
            1000 * Math.max(1, this._connectAttempts), () => {
                this._retryTimer = 0;
                this._connectClient();
                return false;
            });
    }

    // Explicit re-read (panel open, tile click while unavailable).
    // A manual refresh also re-arms the limited connection retries.
    refresh() {
        if (this._destroyed)
            return;
        if (this._client) {
            this._update();
            return;
        }
        this._connectAttempts = 0;
        this._connectClient();
    }

    readEnabled() {
        if (this._destroyed || !this._client)
            return null;
        try {
            this.enabled = !!this._client.wireless_enabled;
            this.hardwareEnabled = !!this._client.wireless_hardware_enabled;
            this.available = true;
            return this.enabled;
        } catch (e) {
            return null;
        }
    }

    _finishPending() {
        this.pending = false;
        this._pendingTarget = null;
        if (this._verifyTimer) {
            safe(() => GLib.source_remove(this._verifyTimer));
            this._verifyTimer = 0;
        }
    }

    _failSwitch() {
        this._finishPending();
        this.error = true;
        logRadioError("Wi-Fi");
        this._update();
    }

    _update() {
        if (this._destroyed || !this._client)
            return;
        this.available = true;
        this.enabled = !!this._client.wireless_enabled;
        this.hardwareEnabled = !!this._client.wireless_hardware_enabled;
        if (this.pending && this.enabled === this._pendingTarget) {
            this._finishPending();
            this.error = false;
        }
        this.networkName = null;
        if (this.enabled) {
            const devices = safe(() => this._client.get_devices()) || [];
            for (const device of devices) {
                if (device.get_device_type && device.get_device_type() === this._NM.DeviceType.WIFI) {
                    const ap = safe(() => device.get_active_access_point());
                    if (ap) {
                        const ssid = safe(() => ap.get_ssid());
                        if (ssid)
                            this.networkName = safe(() => this._NM.utils_ssid_to_utf8(ssid.get_data())) || null;
                    }
                    break;
                }
            }
        }
        this.onChange();
    }

    setEnabled(enabled) {
        if (this._destroyed || this.pending)
            return false;
        if (!this._client) {
            this.error = true;
            this.refresh();
            this.onChange();
            return false;
        }
        const fresh = this.readEnabled();
        if (fresh === null) {
            this.error = true;
            logRadioError("Wi-Fi");
            this.onChange();
            return false;
        }
        if (fresh === enabled) {
            this.error = false;
            this._update();
            return true;
        }
        this.pending = true;
        this._pendingTarget = enabled;
        this.error = false;
        this.onChange();
        try {
            this._client.wireless_set_enabled(enabled);
        } catch (e) {
            this._failSwitch();
            return false;
        }
        this._verifyTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
            this._verifyTimer = 0;
            if (this._destroyed || !this.pending)
                return false;
            if (this.readEnabled() === this._pendingTarget) {
                this._finishPending();
                this.error = false;
                this._update();
            } else {
                this._failSwitch();
            }
            return false;
        });
        return true;
    }

    destroy() {
        this._destroyed = true;
        if (this._verifyTimer)
            safe(() => GLib.source_remove(this._verifyTimer));
        if (this._retryTimer)
            safe(() => GLib.source_remove(this._retryTimer));
        this._verifyTimer = 0;
        this._retryTimer = 0;
        safe(() => this._cancellable.cancel());
        if (this._client) {
            for (const id of this._signalIds)
                safe(() => this._client.disconnect(id));
        }
        this._client = null;
    }
};

// ---- Bluetooth (BlueZ D-Bus) ----
const BLUEZ_ADAPTER_IFACE =
    '<node><interface name="org.bluez.Adapter1">' +
    '<property name="Powered" type="b" access="readwrite"/>' +
    '<property name="Name" type="s" access="read"/>' +
    '</interface></node>';
const BLUEZ_DEVICE_IFACE =
    '<node><interface name="org.bluez.Device1">' +
    '<property name="Name" type="s" access="read"/>' +
    '<property name="Alias" type="s" access="read"/>' +
    '<property name="Connected" type="b" access="read"/>' +
    '<property name="Paired" type="b" access="read"/>' +
    '</interface></node>';
const OBJECT_MANAGER_IFACE =
    '<node><interface name="org.freedesktop.DBus.ObjectManager">' +
    '<method name="GetManagedObjects">' +
    '<arg type="a{oa{sa{sv}}}" direction="out"/>' +
    '</method>' +
    '<signal name="InterfacesAdded"><arg type="o"/><arg type="a{sa{sv}}"/></signal>' +
    '<signal name="InterfacesRemoved"><arg type="o"/><arg type="as"/></signal>' +
    '</interface></node>';

var BluetoothControl = class BluetoothControl {
    constructor(onChange) {
        this.onChange = onChange;
        this.available = false;
        this.enabled = false;
        this.connectedName = null;
        this.pending = false;
        this.error = false;
        this._pendingTarget = null;
        this._adapter = null;
        this._adapterPath = null;
        this._adapterSignalIds = [];
        this._objectManager = null;
        this._objectManagerSignalIds = [];
        this._deviceSignalIds = new Map(); // path -> [ids]
        this._destroyed = false;
        this._devices = new Map(); // path -> proxy
        this._cancellable = new Gio.Cancellable();
        this._connectingObjectManager = false;
        this._objectManagerAttempts = 0;
        this._refreshing = false;
        this._refreshQueued = false;
        this._refreshAttempts = 0;
        this._adapterAttempts = 0;
        this._verifyTimer = 0;
        this._retryTimer = 0;
        this._connectObjectManager();
    }

    _connectObjectManager() {
        if (this._destroyed || this._objectManager ||
            this._connectingObjectManager)
            return;
        this._connectingObjectManager = true;
        this._objectManagerAttempts++;
        try {
            const ObjectManagerProxy = Gio.DBusProxy.makeProxyWrapper(OBJECT_MANAGER_IFACE);
            new ObjectManagerProxy(
                Gio.DBus.system, "org.bluez", "/",
                (proxy, error) => {
                    this._connectingObjectManager = false;
                    if (this._destroyed)
                        return;
                    if (error) {
                        this._objectManager = null;
                        this.available = false;
                        this.error = true;
                        this.onChange();
                        this._scheduleRetry(() => this._connectObjectManager(),
                            this._objectManagerAttempts);
                        return;
                    }
                    this._objectManager = proxy;
                    this._objectManagerAttempts = 0;
                    const added = safe(() => proxy.connectSignal(
                        "InterfacesAdded", () => this._refreshObjects()));
                    const removed = safe(() => proxy.connectSignal(
                        "InterfacesRemoved", () => this._refreshObjects()));
                    if (added) this._objectManagerSignalIds.push(added);
                    if (removed) this._objectManagerSignalIds.push(removed);
                    this._refreshObjects();
                }, this._cancellable);
        } catch (e) {
            this._connectingObjectManager = false;
            this.available = false;
            this.error = true;
            this._scheduleRetry(() => this._connectObjectManager(),
                this._objectManagerAttempts);
        }
    }

    _scheduleRetry(fn, attempts) {
        if (this._destroyed || this._retryTimer || attempts >= 3)
            return;
        this._retryTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
            1000 * Math.max(1, attempts), () => {
                this._retryTimer = 0;
                if (!this._destroyed)
                    fn();
                return false;
            });
    }

    // Explicit re-read (panel open, tile click while unavailable):
    // full ObjectManager refresh, and manual refresh re-arms the
    // limited retries so a stuck tile always has a way back.
    refresh() {
        if (this._destroyed)
            return;
        this._refreshAttempts = 0;
        this._adapterAttempts = 0;
        if (this._objectManager) {
            this._refreshObjects();
            return;
        }
        this._objectManagerAttempts = 0;
        this._connectObjectManager();
    }

    readEnabled() {
        if (this._destroyed || !this._adapter)
            return null;
        try {
            this.enabled = !!this._adapter.Powered;
            this.available = true;
            return this.enabled;
        } catch (e) {
            return null;
        }
    }

    _finishPending() {
        this.pending = false;
        this._pendingTarget = null;
        if (this._verifyTimer) {
            safe(() => GLib.source_remove(this._verifyTimer));
            this._verifyTimer = 0;
        }
    }

    _failSwitch() {
        this._finishPending();
        this.error = true;
        logRadioError("Bluetooth");
        this.onChange();
        this._refreshObjects();
    }

    _refreshObjects() {
        if (this._destroyed)
            return;
        if (!this._objectManager) {
            this._connectObjectManager();
            return;
        }
        if (this._refreshing) {
            this._refreshQueued = true;
            return;
        }
        this._refreshing = true;
        this._objectManager.GetManagedObjectsRemote((result, error) => {
            this._refreshing = false;
            if (this._destroyed)
                return;
            if (error || !result) {
                this._refreshAttempts++;
                this.error = true;
                if (!this._adapter)
                    this.available = false;
                this.onChange();
                this._scheduleRetry(() => this._refreshObjects(),
                    this._refreshAttempts);
                return;
            }
            this._refreshAttempts = 0;
            const objects = result[0];
            let adapterPath = null;
            let adapterPowered = null;
            const devicePaths = [];
            for (const path of Object.keys(objects)) {
                const ifaces = objects[path];
                if (ifaces["org.bluez.Adapter1"]) {
                    adapterPath = path;
                    adapterPowered = variantBool(
                        ifaces["org.bluez.Adapter1"].Powered);
                }
                if (ifaces["org.bluez.Device1"])
                    devicePaths.push(path);
            }
            if (adapterPath && (adapterPath !== this._adapterPath || !this._adapter))
                this._connectAdapter(adapterPath);
            else if (adapterPath && this._adapter) {
                // Same adapter: the ObjectManager answer is a fresh
                // read, so a stale proxy cache cannot keep the tile
                // stuck on a wrong state.
                this.available = true;
                if (adapterPowered !== null)
                    this.enabled = adapterPowered;
                else
                    this.readEnabled();
                if (this.pending && this.enabled === this._pendingTarget) {
                    this._finishPending();
                    this.error = false;
                }
                this.onChange();
            }
            if (!adapterPath) {
                // Adapter vanished (USB dongle removed, bluetoothd
                // restart): forget the path and disconnect the old
                // proxy, otherwise a returning adapter at the same
                // path was never reconnected and the tile stayed
                // grey forever.
                this._disconnectAdapter();
                this._adapterPath = null;
                this.available = false;
                this.enabled = false;
                this.connectedName = null;
                if (this.pending)
                    this._failSwitch();
                else
                    this.onChange();
            }
            for (const path of devicePaths) {
                if (!this._devices.has(path))
                    this._connectDevice(path);
            }
            for (const path of Array.from(this._devices.keys())) {
                if (!devicePaths.includes(path)) {
                    this._disconnectDevice(path);
                    this._devices.delete(path);
                }
            }
            this._updateConnectedName();
            if (this._refreshQueued) {
                this._refreshQueued = false;
                this._refreshObjects();
            }
        });
    }

    _disconnectAdapter() {
        if (this._adapter) {
            for (const id of this._adapterSignalIds)
                safe(() => this._adapter.disconnect(id));
        }
        this._adapterSignalIds = [];
        this._adapter = null;
    }

    _disconnectDevice(path) {
        const proxy = this._devices.get(path);
        if (proxy) {
            for (const id of this._deviceSignalIds.get(path) || [])
                safe(() => proxy.disconnect(id));
        }
        this._deviceSignalIds.delete(path);
    }

    _connectAdapter(path) {
        this._disconnectAdapter();
        this._adapterPath = path;
        this._adapterAttempts++;
        const AdapterProxy = Gio.DBusProxy.makeProxyWrapper(BLUEZ_ADAPTER_IFACE);
        new AdapterProxy(Gio.DBus.system, "org.bluez", path, (proxy, error) => {
            if (this._destroyed || this._adapterPath !== path)
                return; // stale proxy for a vanished/replaced adapter
            if (error) {
                this._adapter = null;
                this._adapterPath = null;
                this.available = false;
                this.error = true;
                this.onChange();
                this._scheduleRetry(() => this._refreshObjects(),
                    this._adapterAttempts);
                return;
            }
            this._adapter = proxy;
            this._adapterAttempts = 0;
            this.available = true;
            this.enabled = !!proxy.Powered;
            if (this.pending && this.enabled === this._pendingTarget) {
                this._finishPending();
                this.error = false;
            }
            const id = safe(() => proxy.connect("g-properties-changed", () => {
                if (this._destroyed || this._adapter !== proxy)
                    return;
                this.enabled = !!proxy.Powered;
                if (this.pending && this.enabled === this._pendingTarget) {
                    this._finishPending();
                    this.error = false;
                }
                this.onChange();
            }));
            if (id) this._adapterSignalIds.push(id);
            this.onChange();
        }, this._cancellable);
    }

    _connectDevice(path) {
        const DeviceProxy = Gio.DBusProxy.makeProxyWrapper(BLUEZ_DEVICE_IFACE);
        new DeviceProxy(Gio.DBus.system, "org.bluez", path, (proxy, error) => {
            if (this._destroyed)
                return;
            if (error) {
                this._scheduleRetry(() => this._refreshObjects(), 1);
                return;
            }
            this._devices.set(path, proxy);
            const id = safe(() => proxy.connect("g-properties-changed",
                () => this._updateConnectedName()));
            if (id) this._deviceSignalIds.set(path, [id]);
            this._updateConnectedName();
        }, this._cancellable);
    }

    _updateConnectedName() {
        if (this._destroyed)
            return;
        let name = null;
        for (const proxy of this._devices.values()) {
            if (proxy.Connected) {
                name = proxy.Alias || proxy.Name || null;
                break;
            }
        }
        if (name !== this.connectedName) {
            this.connectedName = name;
            this.onChange();
        }
    }

    setEnabled(enabled) {
        if (this._destroyed || this.pending)
            return false;
        if (!this._adapter || !this._adapterPath) {
            this.error = true;
            this.refresh();
            this.onChange();
            return false;
        }
        const fresh = this.readEnabled();
        if (fresh === null) {
            this.error = true;
            logRadioError("Bluetooth");
            this.onChange();
            this._refreshObjects();
            return false;
        }
        if (fresh === enabled) {
            this.error = false;
            this.onChange();
            return true;
        }
        this.pending = true;
        this._pendingTarget = enabled;
        this.error = false;
        this.onChange();
        const path = this._adapterPath;
        try {
            Gio.DBus.system.call("org.bluez", path,
                "org.freedesktop.DBus.Properties", "Set",
                new GLib.Variant("(ssv)", ["org.bluez.Adapter1", "Powered",
                    new GLib.Variant("b", enabled)]),
                null, Gio.DBusCallFlags.NONE, 3000, this._cancellable,
                (connection, result) => {
                    if (this._destroyed)
                        return;
                    try {
                        Gio.DBus.system.call_finish(result);
                    } catch (e) {
                        if (this.pending)
                            this._failSwitch();
                        return;
                    }
                    // PropertiesChanged normally completes the
                    // pending state; the verify timer below is the
                    // read-back guarantee when it does not arrive.
                    this._refreshObjects();
                });
        } catch (e) {
            this._failSwitch();
            return false;
        }
        this._verifyTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
            this._verifyTimer = 0;
            if (this._destroyed || !this.pending)
                return false;
            if (this.readEnabled() === this._pendingTarget) {
                this._finishPending();
                this.error = false;
                this.onChange();
            } else {
                this._failSwitch();
            }
            return false;
        });
        return true;
    }

    destroy() {
        this._destroyed = true;
        if (this._verifyTimer)
            safe(() => GLib.source_remove(this._verifyTimer));
        if (this._retryTimer)
            safe(() => GLib.source_remove(this._retryTimer));
        this._verifyTimer = 0;
        this._retryTimer = 0;
        safe(() => this._cancellable.cancel());
        if (this._objectManager) {
            for (const id of this._objectManagerSignalIds)
                safe(() => this._objectManager.disconnectSignal(id));
        }
        this._objectManagerSignalIds = [];
        this._disconnectAdapter();
        this._adapterPath = null;
        for (const path of Array.from(this._devices.keys()))
            this._disconnectDevice(path);
        this._devices.clear();
        this._objectManager = null;
    }
};

// ---- Night light (Cinnamon settings daemon GSettings) ----
var NightLightControl = class NightLightControl {
    constructor(onChange) {
        this.onChange = onChange;
        this.available = false;
        this.enabled = false;
        this.scheduleAutomatic = true;
        this.scheduleFrom = null; // decimal hours, e.g. 22.5
        this.scheduleTo = null;
        this._settings = null;
        this._signalId = 0;
        this._destroyed = false;
        try {
            const source = Gio.SettingsSchemaSource.get_default();
            const schema = source &&
                source.lookup("org.cinnamon.settings-daemon.plugins.color", true);
            if (schema) {
                this._schema = schema;
                this._settings = new Gio.Settings({
                    schema_id: "org.cinnamon.settings-daemon.plugins.color"
                });
                this.available = true;
                this._read();
                // Any night-light key (enabled or schedule) refreshes
                // the tile subtitle; the schedule itself is never
                // written by ZsCenter, only the enabled switch.
                this._signalId = this._settings.connect("changed", () => {
                    if (this._destroyed)
                        return;
                    this._read();
                    this.onChange();
                });
            }
        } catch (e) {
            this.available = false;
        }
    }

    _read() {
        if (!this._settings)
            return;
        const has = key => safe(() => this._schema.has_key(key));
        this.enabled = this._settings.get_boolean("night-light-enabled");
        this.scheduleAutomatic = has("night-light-schedule-automatic")
            ? this._settings.get_boolean("night-light-schedule-automatic") : true;
        this.scheduleFrom = has("night-light-schedule-from")
            ? this._settings.get_double("night-light-schedule-from") : null;
        this.scheduleTo = has("night-light-schedule-to")
            ? this._settings.get_double("night-light-schedule-to") : null;
    }

    setEnabled(enabled) {
        if (!this._destroyed && this._settings)
            safe(() => this._settings.set_boolean("night-light-enabled", enabled));
    }

    destroy() {
        this._destroyed = true;
        if (this._settings && this._signalId)
            safe(() => this._settings.disconnect(this._signalId));
        this._settings = null;
    }
};

// ---- Volume (Cvc mixer, same library as the stock sound applet) ----
var VolumeControl = class VolumeControl {
    constructor(onChange) {
        this.onChange = onChange;
        this.available = false;
        this.value = 0; // 0..1 of normal maximum
        this.muted = false;
        this._control = null;
        this._sink = null;
        this._destroyed = false;
        this._controlSignalIds = [];
        this._coalescer = makeCoalescer(50, (value, done) => {
            this._sendValue(value);
            done();
        }, () => this._readSink());
        this._sinkSignalIds = [];
        try {
            const Cvc = imports.gi.Cvc;
            this._Cvc = Cvc;
            this._control = new Cvc.MixerControl({ name: "ZsCenter Volume Control" });
            this._controlSignalIds.push(
                this._control.connect("state-changed", () => this._updateSink()));
            this._controlSignalIds.push(
                this._control.connect("active-output-update", () => this._updateSink()));
            this._volumeNorm = this._control.get_vol_max_norm();
            this._control.open();
        } catch (e) {
            this.available = false;
        }
    }

    _updateSink() {
        if (this._destroyed || !this._control ||
            this._control.get_state() !== this._Cvc.MixerControlState.READY)
            return;
        const sink = safe(() => this._control.get_default_sink());
        if (sink !== this._sink) {
            if (this._sink) {
                for (const id of this._sinkSignalIds)
                    safe(() => this._sink.disconnect(id));
            }
            this._sinkSignalIds = [];
            this._sink = sink || null;
            if (this._sink) {
                this._sinkSignalIds.push(this._sink.connect("notify::volume", () => this._readSink()));
                this._sinkSignalIds.push(this._sink.connect("notify::is-muted", () => this._readSink()));
            }
        }
        this._readSink();
    }

    _readSink() {
        if (this._destroyed)
            return;
        const available = !!this._sink;
        let muted = this.muted;
        let value = this.value;
        if (this._sink) {
            muted = !!this._sink.is_muted;
            value = muted ? 0 :
                Math.max(0, Math.min(1, this._sink.volume / this._volumeNorm));
        }
        if (available === this.available && muted === this.muted &&
            Math.abs(value - this.value) < 0.001)
            return;
        this.available = available;
        this.muted = muted;
        this.value = value;
        this.onChange();
    }

    setValue(value) {
        if (this._destroyed || !this._sink)
            return;
        const clamped = Math.max(0, Math.min(1, value));
        // Coalesced: a drag fires value-changed per motion event and
        // push_volume must not be called for every one of them.
        if (this._coalescer)
            this._coalescer.offer(clamped);
        else
            this._sendValue(clamped);
    }

    _sendValue(clamped) {
        if (!this._sink)
            return;
        safe(() => {
            this._sink.volume = clamped * this._volumeNorm;
            this._sink.push_volume();
            if (clamped > 0 && this._sink.is_muted)
                this._sink.change_is_muted(false);
        });
    }

    destroy() {
        this._destroyed = true;
        if (this._coalescer)
            this._coalescer.destroy();
        if (this._sink) {
            for (const id of this._sinkSignalIds)
                safe(() => this._sink.disconnect(id));
        }
        this._sinkSignalIds = [];
        if (this._control) {
            for (const id of this._controlSignalIds)
                safe(() => this._control.disconnect(id));
            safe(() => this._control.close());
        }
        this._controlSignalIds = [];
        this._sink = null;
        this._control = null;
    }
};

// ---- Brightness (Cinnamon settings daemon, logind fallback) ----
// Primary path: org.cinnamon.SettingsDaemon.Power.Screen with
// GetPercentage/SetPercentage and a Changed signal, same as the
// stock power applet. On the test Wayland session that interface did
// not answer (greyed "Brightness unavailable"), so
// there is a fallback through logind, the other official path:
// org.freedesktop.login1.Session.SetBrightness("backlight", name,
// raw) on the session object (system bus), which needs no privileges
// for the active session owner. logind deliberately does no device
// enumeration or change notification (systemd logind docs), so the
// device is discovered by reading /sys/class/backlight (type,
// max_brightness, brightness; read-only, no shell commands) and the
// value is re-read whenever the panel opens. If neither path works,
// available stays false and the panel shows the greyed row.
const LOGIND_SESSION_IFACE =
    '<node><interface name="org.freedesktop.login1.Session">' +
    '<method name="SetBrightness">' +
    '<arg type="s" direction="in"/><arg type="s" direction="in"/>' +
    '<arg type="u" direction="in"/></method>' +
    '</interface></node>';

function readSysfsText(path) {
    try {
        const [ok, contents] = Gio.File.new_for_path(path).load_contents(null);
        if (!ok)
            return null;
        return imports.byteArray.toString(contents).trim();
    } catch (e) {
        return null;
    }
}

var BrightnessControl = class BrightnessControl {
    constructor(onChange) {
        this.onChange = onChange;
        this.available = false;
        this.value = 0; // 0..1
        this._proxy = null;       // settings-daemon proxy
        this._csdUsable = false;
        this._device = null;      // {name, type, maxBrightness} for logind
        this._logindProxy = null;
        this._logindProxyPending = false;
        this._logindWaiter = null; // {clamped, done} while proxy loads
        this._refreshing = false;
        this._destroyed = false;
        this._proxySignalIds = [];
        this._proxyDbusSignalIds = [];
        this._cancellable = new Gio.Cancellable();
        // 120 ms coalescing: logind SetBrightness writes the
        // backlight device, which is slow enough that per-motion
        // calls froze the whole desktop live (0.2.1).
        this._coalescer = makeCoalescer(120, (value, done) =>
            this._sendValue(value, done),
            // Watchdog: a lost D-Bus callback re-reads the real value.
            () => { if (!this._destroyed) this.refresh(); });
        try {
            const Interfaces = imports.misc.interfaces;
            Interfaces.getDBusProxyAsync(
                "org.cinnamon.SettingsDaemon.Power.Screen",
                (proxy, error) => {
                    if (this._destroyed)
                        return;
                    if (error || !proxy) { this._readLogind(); return; }
                    this._proxy = proxy;
                    const changed = safe(() => proxy.connectSignal(
                        "Changed", () => this._read()));
                    const owner = safe(() => proxy.connect(
                        "notify::g-name-owner", () => this._read()));
                    if (changed) this._proxyDbusSignalIds.push(changed);
                    if (owner) this._proxySignalIds.push(owner);
                    this._read();
                });
        } catch (e) {
            this._readLogind();
        }
    }

    _read() {
        if (this._destroyed)
            return;
        if (this._proxy && this._proxy.g_name_owner) {
            safe(() => this._proxy.GetPercentageRemote((percent, error) => {
                if (this._destroyed)
                    return;
                if (error || typeof percent !== "number") {
                    this._csdUsable = false;
                    this._readLogind();
                    return;
                }
                this._csdUsable = true;
                this._setReadValue(Math.max(0, Math.min(1, percent / 100)));
            }));
            return;
        }
        this._csdUsable = false;
        this._readLogind();
    }

    _discoverDevice() {
        const Logic = imports.zscenterLogic.Logic;
        const devices = [];
        try {
            const dir = Gio.File.new_for_path("/sys/class/backlight");
            const enumerator = dir.enumerate_children(
                "standard::name", Gio.FileQueryInfoFlags.NONE, null);
            let info;
            while ((info = enumerator.next_file(null)) !== null) {
                const name = info.get_name();
                const base = "/sys/class/backlight/" + name;
                devices.push({
                    name: name,
                    type: readSysfsText(base + "/type"),
                    maxBrightness: parseInt(readSysfsText(base + "/max_brightness"), 10)
                });
            }
            enumerator.close(null);
        } catch (e) { /* no backlight class: stays unavailable */ }
        return Logic.chooseBacklightDevice(devices);
    }

    _readLogind() {
        if (this._destroyed)
            return;
        if (!this._device)
            this._device = this._discoverDevice();
        if (!this._device) {
            if (this.available) {
                this.available = false;
                this.onChange();
            }
            return;
        }
        const Logic = imports.zscenterLogic.Logic;
        const raw = parseInt(readSysfsText(
            "/sys/class/backlight/" + this._device.name + "/brightness"), 10);
        const fraction = Logic.brightnessFraction(raw, this._device.maxBrightness);
        if (fraction === null) {
            if (this.available) {
                this.available = false;
                this.onChange();
            }
            return;
        }
        this._setReadValue(fraction);
        this._ensureLogindProxy();
    }

    _ensureLogindProxy() {
        if (this._logindProxy || this._logindProxyPending || !this._device)
            return;
        this._logindProxyPending = true;
        try {
            const SessionProxy = Gio.DBusProxy.makeProxyWrapper(LOGIND_SESSION_IFACE);
            new SessionProxy(Gio.DBus.system, "org.freedesktop.login1",
                "/org/freedesktop/login1/session/self",
                (proxy, error) => {
                    this._logindProxyPending = false;
                    if (this._destroyed) {
                        const pendingWaiter = this._logindWaiter;
                        this._logindWaiter = null;
                        if (pendingWaiter)
                            pendingWaiter.done();
                        return;
                    }
                    const waiter = this._logindWaiter;
                    this._logindWaiter = null;
                    if (error) {
                        if (waiter)
                            waiter.done();
                        return;
                    }
                    this._logindProxy = proxy;
                    if (waiter)
                        this._sendValue(waiter.clamped, waiter.done);
                }, this._cancellable);
        } catch (e) {
            this._logindProxyPending = false;
            const waiter = this._logindWaiter;
            this._logindWaiter = null;
            if (waiter)
                waiter.done();
        }
    }

    // Notify only on a real change. Unconditional onChange here fed
    // the applet's slider refresh, which re-read brightness, which
    // notified again: a synchronous recursion of sysfs reads on the
    // main thread that froze the desktop while dragging (0.2.1).
    _setReadValue(fraction) {
        if (this._destroyed)
            return;
        if (this.available && Math.abs(fraction - this.value) < 0.001)
            return;
        this.available = true;
        this.value = fraction;
        this.onChange();
    }

    // Called when the panel opens; cheap single read, the Changed
    // signal (settings daemon) or this re-read (logind) covers it.
    refresh() {
        if (this._destroyed || this._refreshing)
            return;
        this._refreshing = true;
        try {
            this._read();
        } finally {
            this._refreshing = false;
        }
    }

    setValue(value) {
        if (this._destroyed)
            return;
        // 2% floor: a drag must never take the screen fully dark.
        const Logic = imports.zscenterLogic.Logic;
        const clamped = Logic.clampBrightnessFraction(value);
        if (this._coalescer)
            this._coalescer.offer(clamped);
        else
            this._sendValue(clamped, () => {});
    }

    // One asynchronous call; done() fires exactly once on every
    // path so the coalescer can release the next (latest) value.
    _sendValue(clamped, done) {
        if (this._destroyed) {
            done();
            return;
        }
        clamped = imports.zscenterLogic.Logic.clampBrightnessFraction(clamped);
        if (this._csdUsable && this._proxy) {
            const percent = Math.round(clamped * 100);
            let finished = false;
            const finish = error => {
                if (finished)
                    return;
                finished = true;
                if (!error)
                    this._setReadValue(clamped);
                else if (!this._destroyed)
                    this.refresh(); // show the real value after a failure
                done();
            };
            try {
                this._proxy.SetPercentageRemote(percent,
                    (result, error) => finish(error));
            } catch (e) {
                finish(e);
            }
            return;
        }
        if (!this._device) {
            done();
            return;
        }
        const Logic = imports.zscenterLogic.Logic;
        const raw = Logic.rawBrightness(clamped, this._device.maxBrightness);
        if (raw === null) {
            done();
            return;
        }
        const send = () => {
            if (!this._logindProxy) {
                done();
                return;
            }
            let finished = false;
            const finish = error => {
                if (finished)
                    return;
                finished = true;
                if (!error)
                    this._setReadValue(clamped);
                else if (!this._destroyed)
                    this.refresh();
                done();
            };
            try {
                this._logindProxy.SetBrightnessRemote(
                    "backlight", this._device.name, raw,
                    (result, error) => finish(error));
            } catch (e) {
                finish(e);
            }
        };
        if (this._logindProxy) {
            send();
            return;
        }
        // Proxy still loading: keep only the latest waiter so the
        // final drag value is sent once the proxy is ready; the
        // superseded waiter's done() releases the coalescer.
        if (this._logindWaiter)
            this._logindWaiter.done();
        this._logindWaiter = { clamped: clamped, done: done };
        this._ensureLogindProxy();
        if (!this._logindProxyPending && !this._logindProxy) {
            const waiter = this._logindWaiter;
            this._logindWaiter = null;
            if (waiter)
                waiter.done();
        }
    }

    destroy() {
        this._destroyed = true;
        if (this._coalescer)
            this._coalescer.destroy();
        safe(() => this._cancellable.cancel());
        if (this._proxy) {
            for (const id of this._proxyDbusSignalIds)
                safe(() => this._proxy.disconnectSignal(id));
            for (const id of this._proxySignalIds)
                safe(() => this._proxy.disconnect(id));
        }
        this._proxySignalIds = [];
        this._proxyDbusSignalIds = [];
        if (this._logindWaiter) {
            this._logindWaiter.done();
            this._logindWaiter = null;
        }
        this._proxy = null;
        this._logindProxy = null;
    }
};
