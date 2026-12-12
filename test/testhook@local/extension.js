// Test-only helper. Never shipped: enables unsafe mode so the test runner can drive the shell via Eval.
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

export default class TestHook extends Extension {
    enable() {
        global.context.unsafe_mode = true;
        const seat = Clutter.get_default_backend().get_default_seat();
        globalThis.TH = {
            Main, Clutter, Meta, Shell,
            kb: seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE),
            ptr: seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE),
        };
    }
    disable() {}
}
