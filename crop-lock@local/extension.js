// Crop And Lock for GNOME Shell (Wayland + X11).
// Thumbnail mode: live, cropped, always-on-top clone of a window region (view only).
// Reparent mode: Wayland forbids real reparenting, so the window itself is clipped to the
// region (paint + input), kept on top and framed. Hotkey again or x restores it.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const MIN_SIZE = 10;
const DOUBLE_CLICK_MS = 400;
const TITLE_H = 34;       // frame title bar height
const BORDER = 6;         // frame resize border
const RESIZE_CORNER = 20; // corner hit zone
const MIN_THUMB = 40;     // smallest crop/thumbnail side, px
const MAX_SCALE = 8;
const SELECT_TIMEOUT_S = 30; // selection auto-cancels so input can never stay grabbed

// Crop origin in window-actor coordinates. The crop is anchored to the frame rect, the actor to
// the buffer rect (frame + CSD shadows). Both rects update together, unlike actor.x/y, which
// Mutter syncs later, so using the actor position would show the wrong region right after a move.
function cropOrigin(win, sel) {
    const f = win.get_frame_rect(), b = win.get_buffer_rect();
    return [f.x - b.x + sel.x, f.y - b.y + sel.y];
}

// Which edges of a w x h frame a frame-local point is on, e.g. {l:true, b:true} = bottom-left corner.
function edgesAt(w, h, lx, ly) {
    const l = lx < BORDER, r = lx > w - BORDER, t = ly < BORDER, b = ly > h - BORDER;
    // Corners are bigger than the edges so they are easy to hit.
    const c = RESIZE_CORNER;
    const nearL = lx < c, nearR = lx > w - c, nearT = ly < c, nearB = ly > h - c;
    return {
        l: l || ((t || b) && nearL), r: r || ((t || b) && nearR),
        t: t || ((l || r) && nearT), b: b || ((l || r) && nearB),
    };
}

const anyEdge = e => e.l || e.r || e.t || e.b;

function cursorFor({l, r, t, b}) {
    if ((t && l) || (b && r))
        return Clutter.CursorType.NWSE_RESIZE;
    if ((t && r) || (b && l))
        return Clutter.CursorType.NESW_RESIZE;
    if (l || r)
        return Clutter.CursorType.EW_RESIZE;
    return t || b ? Clutter.CursorType.NS_RESIZE : Clutter.CursorType.DEFAULT;
}

const FRAME_BG = '#303030';

// Title label + round close button for a window-like frame.
function makeTitleBar(parent, win, prefix) {
    const title = new St.Label({
        text: `${prefix}${win.get_title() ?? ''}`, clip_to_allocation: true,
        style: 'color: #e8e8e8; font-weight: bold; font-size: 10pt;',
    });
    const close = new St.Label({ // hit-tested by the frame's press handler
        text: '\u00d7', width: 24, height: 24,
        style: 'color: #e8e8e8; background-color: rgba(255,255,255,0.12); border-radius: 12px;' +
            'font-size: 13pt; text-align: center;',
    });
    parent.add_child(title);
    parent.add_child(close);
    const id = win.connect('notify::title', () => (title.text = `${prefix}${win.get_title() ?? ''}`));
    return {
        layout(width) {
            close.set_position(width - close.width - 6, (TITLE_H - close.height) / 2);
            title.set_position(12, (TITLE_H - title.height) / 2);
            title.width = Math.max(0, close.x - 20);
        },
        hitsClose: (lx, ly) => lx >= close.x && lx <= close.x + close.width &&
            ly >= close.y && ly <= close.y + close.height,
        disconnect: () => win.disconnect(id),
    };
}

function frameLocal(actor, e) {
    const [px, py] = e.get_coords();
    const [, lx, ly] = actor.transform_stage_point(px, py);
    return [px, py, lx, ly];
}

export default class CropLockExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._thumbs = new Set();
        this._cropped = new Map(); // MetaWindow -> {chrome, layout, dispose, ids, actorIds, wasAbove}
        for (const [key, mode] of [['thumbnail-hotkey', 'thumbnail'], ['reparent-hotkey', 'reparent']]) {
            Main.wm.addKeybinding(key, this._settings, Meta.KeyBindingFlags.NONE,
                Shell.ActionMode.NORMAL | Shell.ActionMode.POPUP, () => this._start(mode));
        }
        this._overviewIds = [
            Main.overview.connect('showing', () => {
                this._thumbs.forEach(t => t.hide());
                this._cropped.forEach(c => c.chrome.hide());
            }),
            Main.overview.connect('hidden', () => {
                this._thumbs.forEach(t => t.show());
                this._cropped.forEach(c => c.layout());
            }),
        ];
    }

    disable() {
        Main.wm.removeKeybinding('thumbnail-hotkey');
        Main.wm.removeKeybinding('reparent-hotkey');
        this._overviewIds.forEach(id => Main.overview.disconnect(id));
        this._cancelSelect?.();
        [...this._thumbs].forEach(t => t.destroy());
        [...this._cropped.keys()].forEach(w => this._uncrop(w));
        this._settings = this._thumbs = this._cropped = null;
    }

    _start(mode) {
        if (this._cancelSelect) { // pressing the hotkey again also cancels
            this._cancelSelect();
            return;
        }
        const win = global.display.focus_window;
        if (!win || !win.get_compositor_private())
            return;
        if (mode === 'reparent' && this._cropped.has(win)) {
            this._uncrop(win);
            return;
        }
        this._select(win, sel => mode === 'thumbnail' ? this._thumbnail(win, sel) : this._crop(win, sel));
    }

    // Dim the window, let the user drag a rectangle over it. sel is relative to the frame rect.
    // Fail-safe: the modal grab lives on the overlay, and destroying the overlay always
    // releases it (Main.pushModal pops on destroy). Every exit path, including errors and
    // a timeout, destroys the overlay, so input can never stay stuck.
    _select(win, done) {
        const f = win.get_frame_rect();
        const overlay = new St.Widget({
            reactive: true, x: f.x, y: f.y, width: f.width, height: f.height,
            style: 'background-color: rgba(0,0,0,0.4);',
        });
        const box = new St.Widget({
            visible: false,
            style: 'border: 2px solid #3584e4; background-color: rgba(53,132,228,0.2);',
        });
        overlay.add_child(box);
        Main.layoutManager.addTopChrome(overlay);

        let start = null, sel = null, unmanagedId = 0, timeoutId = 0;
        const finish = ok => {
            if (!this._cancelSelect)
                return;
            this._cancelSelect = null;
            if (unmanagedId)
                win.disconnect(unmanagedId);
            if (timeoutId)
                GLib.source_remove(timeoutId);
            overlay.destroy(); // pops the modal grab
            if (ok && sel && sel.w >= MIN_SIZE && sel.h >= MIN_SIZE) {
                try {
                    done(sel);
                } catch (e) {
                    logError(e, 'crop-lock');
                }
            }
        };
        this._cancelSelect = () => finish(false);

        try {
            Main.pushModal(overlay, {actionMode: Shell.ActionMode.POPUP});
            overlay.grab_key_focus();
            unmanagedId = win.connect('unmanaged', () => finish(false));
            timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, SELECT_TIMEOUT_S, () => {
                timeoutId = 0;
                finish(false);
                return GLib.SOURCE_REMOVE;
            });
        } catch (e) {
            logError(e, 'crop-lock');
            finish(false);
            return;
        }

        const local = e => {
            const [x, y] = e.get_coords();
            return [Math.min(Math.max(x - f.x, 0), f.width), Math.min(Math.max(y - f.y, 0), f.height)];
        };
        // One captured-event handler sees every event under the modal grab.
        overlay.connect('captured-event', (a, e) => {
            try {
                switch (e.type()) {
                case Clutter.EventType.KEY_PRESS:
                    if (e.get_key_symbol() === Clutter.KEY_Escape)
                        finish(false);
                    break;
                case Clutter.EventType.BUTTON_PRESS:
                    if (e.get_button() !== Clutter.BUTTON_PRIMARY)
                        finish(false);
                    else
                        start = local(e);
                    break;
                case Clutter.EventType.MOTION: {
                    if (!start)
                        break;
                    const [x, y] = local(e);
                    sel = {x: Math.min(x, start[0]), y: Math.min(y, start[1]),
                        w: Math.abs(x - start[0]), h: Math.abs(y - start[1])};
                    box.set_position(sel.x, sel.y);
                    box.set_size(sel.w, sel.h);
                    box.show();
                    break;
                }
                case Clutter.EventType.BUTTON_RELEASE:
                    if (start)
                        finish(true);
                    break;
                }
            } catch (err) {
                logError(err, 'crop-lock');
                finish(false);
            }
            return Clutter.EVENT_STOP;
        });
    }

    // Thumbnail window: title bar (drag to move, x to close, double-click to focus the source),
    // edges and corners resize it. The cropped content keeps its aspect ratio.
    _thumbnail(win, sel) {
        const actor = win.get_compositor_private();
        const f0 = win.get_frame_rect();
        const frame = new St.Widget({
            reactive: true,
            // Content lands exactly over the selected region.
            x: f0.x + sel.x - BORDER, y: f0.y + sel.y - TITLE_H,
            style: `background-color: #303030; border-radius: 10px 10px 4px 4px;
                    box-shadow: 0 4px 16px rgba(0,0,0,0.55); border: 1px solid rgba(255,255,255,0.12);`,
        });
        const content = new St.Widget({clip_to_allocation: true, x: BORDER, y: TITLE_H});
        const clone = new Clutter.Clone({source: actor});
        content.add_child(clone);
        const bar = makeTitleBar(frame, win, 'Crop: ');
        frame.add_child(content);
        frame._cropContent = content; // for tests
        Main.layoutManager.addTopChrome(frame);
        this._thumbs.add(frame);
        if (Main.overview.visible)
            frame.hide();

        let scale = 1;
        const layout = () => {
            const [ox, oy] = cropOrigin(win, sel);
            const cw = Math.round(sel.w * scale), ch = Math.round(sel.h * scale);
            clone.set_scale(scale, scale);
            clone.set_position(-ox * scale, -oy * scale);
            content.set_size(cw, ch);
            frame.set_size(cw + 2 * BORDER, TITLE_H + ch + BORDER);
            bar.layout(frame.width);
        };
        layout();

        const winIds = [
            win.connect('size-changed', layout),
            win.connect('position-changed', layout),
            win.connect('unmanaged', () => frame.destroy()),
        ];
        let drag = null, lastPress = 0;
        frame.connect('destroy', () => {
            winIds.forEach(id => win.disconnect(id));
            bar.disconnect();
            this._thumbs?.delete(frame);
            drag?.grab.dismiss();
        });

        frame.connect('button-press-event', (a, e) => {
            if (e.get_button() !== Clutter.BUTTON_PRIMARY)
                return Clutter.EVENT_PROPAGATE;
            const [px, py, lx, ly] = frameLocal(frame, e);
            const edges = edgesAt(frame.width, frame.height, lx, ly);
            if (anyEdge(edges)) {
                drag = {resize: edges, px, py, x: frame.x, y: frame.y, w: frame.width, h: frame.height,
                    scale, grab: global.stage.grab(frame)};
                return Clutter.EVENT_STOP;
            }
            if (bar.hitsClose(lx, ly)) {
                frame.destroy();
                return Clutter.EVENT_STOP;
            }
            // GNOME 50 dropped ClutterEvent.get_click_count(); detect double-click by time.
            const t = e.get_time();
            if (t - lastPress < DOUBLE_CLICK_MS) {
                lastPress = 0;
                win.activate(global.get_current_time());
                return Clutter.EVENT_STOP;
            }
            lastPress = t;
            drag = {dx: px - frame.x, dy: py - frame.y, grab: global.stage.grab(frame)};
            frame.set_cursor_type(Clutter.CursorType.GRABBING);
            return Clutter.EVENT_STOP;
        });
        frame.connect('motion-event', (a, e) => {
            const [px, py, lx, ly] = frameLocal(frame, e);
            if (!drag) {
                frame.set_cursor_type(cursorFor(edgesAt(frame.width, frame.height, lx, ly)));
                return Clutter.EVENT_PROPAGATE;
            }
            if (!drag.resize) {
                frame.set_position(px - drag.dx, py - drag.dy);
                return Clutter.EVENT_STOP;
            }
            // Resize: scale the content from the dragged edges, keep the opposite edges anchored.
            const {l, r, t, b} = drag.resize;
            const cw0 = drag.w - 2 * BORDER, ch0 = drag.h - TITLE_H - BORDER;
            const cw = cw0 + (r ? px - drag.px : l ? drag.px - px : 0);
            const ch = ch0 + (b ? py - drag.py : t ? drag.py - py : 0);
            const sx = cw / sel.w, sy = ch / sel.h;
            const horiz = l || r, vert = t || b;
            scale = Math.min(Math.max(horiz && vert ? Math.max(sx, sy) : horiz ? sx : sy,
                MIN_THUMB / Math.min(sel.w, sel.h)), MAX_SCALE);
            layout();
            frame.set_position(l ? drag.x + drag.w - frame.width : drag.x,
                t ? drag.y + drag.h - frame.height : drag.y);
            return Clutter.EVENT_STOP;
        });
        frame.connect('button-release-event', () => {
            if (!drag)
                return Clutter.EVENT_PROPAGATE;
            drag.grab.dismiss();
            drag = null;
            frame.set_cursor_type(Clutter.CursorType.DEFAULT);
            return Clutter.EVENT_STOP;
        });
        frame.connect('leave-event', () => {
            if (!drag)
                frame.set_cursor_type(Clutter.CursorType.DEFAULT);
        });
        frame.connect('scroll-event', (a, e) => {
            let up;
            const dir = e.get_scroll_direction();
            if (dir === Clutter.ScrollDirection.SMOOTH)
                up = e.get_scroll_delta()[1] < 0;
            else if (dir === Clutter.ScrollDirection.UP || dir === Clutter.ScrollDirection.DOWN)
                up = dir === Clutter.ScrollDirection.UP;
            else
                return Clutter.EVENT_PROPAGATE;
            scale = Math.min(Math.max(scale * (up ? 1.05 : 1 / 1.05),
                MIN_THUMB / Math.min(sel.w, sel.h)), MAX_SCALE);
            layout();
            return Clutter.EVENT_STOP;
        });
    }

    // Reparent mode. The real window is clipped to the crop (paint + input) and wrapped in a
    // frame made of four strips around the crop, so clicks inside still reach the window.
    // Title bar drags the window, edges/corners scale the cropped view (the real window keeps
    // its size; only its actor is scaled, and Mutter maps input through that transform),
    // x restores the window.
    _crop(win, sel) {
        const actor = win.get_compositor_private();
        let scale = 1;
        // Visual offset for when Mutter will not place the real window where the frame wants it
        // (e.g. keeps it on screen). Usually 0. Input follows the actor transform, so it still works.
        const off = {x: 0, y: 0};
        let want = null, fixId = 0;
        // Non-reactive container: only the strips are hit, the hole over the crop is not.
        const chrome = new St.Widget({reactive: false});
        const strip = style => {
            const w = new St.Widget({reactive: true, style: `background-color: ${FRAME_BG}; ${style}`});
            chrome.add_child(w);
            return w;
        };
        const top = strip('border-radius: 10px 10px 0 0;');
        const left = strip(''), right = strip('');
        const bottom = strip('border-radius: 0 0 4px 4px;');
        const bar = makeTitleBar(chrome, win, '');
        Main.layoutManager.addTopChrome(chrome);

        const layout = () => {
            const [ox, oy] = cropOrigin(win, sel);
            actor.set_clip(ox, oy, sel.w, sel.h);
            // Scale around the crop origin so the crop's top-left stays where the frame is.
            want = {s: scale, tx: ox * (1 - scale) + off.x, ty: oy * (1 - scale) + off.y};
            actor.set_scale(scale, scale);
            actor.set_translation(want.tx, want.ty, 0);
            // Mutter skips painting whatever an opaque window covers (occlusion culling). With the
            // window clipped, that area would show garbage; opacity 254 turns culling off for it.
            actor.opacity = 254;
            const f = win.get_frame_rect();
            f.x += off.x;
            f.y += off.y;
            const cw = Math.round(sel.w * scale), ch = Math.round(sel.h * scale);
            const W = cw + 2 * BORDER, H = TITLE_H + ch + BORDER;
            chrome.set_position(f.x + sel.x - BORDER, f.y + sel.y - TITLE_H);
            chrome.set_size(W, H);
            top.set_position(0, 0); top.set_size(W, TITLE_H);
            left.set_position(0, TITLE_H); left.set_size(BORDER, ch);
            right.set_position(W - BORDER, TITLE_H); right.set_size(BORDER, ch);
            bottom.set_position(0, H - BORDER); bottom.set_size(W, BORDER);
            bar.layout(W);
            chrome.visible = actor.visible && !win.minimized && !Main.overview.visible;
        };
        // Shell animations (minimize/unminimize/map) reset the actor's scale, translation, opacity
        // when they finish, without any transition signal. Re-apply ours once nothing animates.
        const restoreTransform = () => {
            if (fixId)
                return;
            fixId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
                fixId = 0;
                const animating = ['scale-x', 'scale-y', 'translation-x', 'translation-y', 'opacity']
                    .some(p => actor.get_transition(p));
                const drift = want && (actor.opacity !== 254 || Math.abs(actor.scale_x - want.s) > 1e-3 ||
                    Math.abs(actor.translation_x - want.tx) > 0.5 ||
                    Math.abs(actor.translation_y - want.ty) > 0.5);
                if (animating)
                    restoreTransform(); // check again after the animation
                else if (drift)
                    layout();
                return GLib.SOURCE_REMOVE;
            });
        };

        // Put the window's (visual) frame origin at x, y.
        const moveTo = (x, y) => {
            win.move_frame(false, Math.round(x), Math.round(y));
            const f = win.get_frame_rect();
            off.x = Math.round(x) - f.x;
            off.y = Math.round(y) - f.y;
            layout();
        };
        layout();
        const wasAbove = win.is_above();
        win.make_above();

        // Handlers live on the reactive strips: Clutter does not emit events on the
        // non-reactive container. Coordinates are still taken relative to the container.
        let drag = null, disposed = false;
        const strips = [top, left, right, bottom];
        const on = (signal, fn) => strips.forEach(st => st.connect(signal, fn));
        // Destroying the frame emits leave-event on strips already gone; skip them then.
        const setCursor = c => !disposed && strips.forEach(st => st.set_cursor_type(c));
        on('button-press-event', (a, e) => {
            if (e.get_button() !== Clutter.BUTTON_PRIMARY)
                return Clutter.EVENT_PROPAGATE;
            const [px, py, lx, ly] = frameLocal(chrome, e);
            const edges = edgesAt(chrome.width, chrome.height, lx, ly);
            if (!anyEdge(edges) && bar.hitsClose(lx, ly)) {
                this._uncrop(win);
                return Clutter.EVENT_STOP;
            }
            win.activate(global.get_current_time());
            const f = win.get_frame_rect();
            drag = {resize: anyEdge(edges) ? edges : null, px, py, fx: f.x + off.x, fy: f.y + off.y, scale,
                grab: global.stage.grab(a)};
            setCursor(drag.resize ? cursorFor(edges) : Clutter.CursorType.GRABBING);
            return Clutter.EVENT_STOP;
        });
        on('motion-event', (a, e) => {
            const [px, py, lx, ly] = frameLocal(chrome, e);
            if (!drag) {
                setCursor(cursorFor(edgesAt(chrome.width, chrome.height, lx, ly)));
                return Clutter.EVENT_PROPAGATE;
            }
            const dx = px - drag.px, dy = py - drag.py;
            if (!drag.resize) {
                moveTo(drag.fx + dx, drag.fy + dy);
                return Clutter.EVENT_STOP;
            }
            // Scale the view; aspect ratio kept, opposite edges anchored by moving the window.
            const {l, r, t, b} = drag.resize;
            const cw0 = sel.w * drag.scale, ch0 = sel.h * drag.scale;
            const sx = (cw0 + (r ? dx : l ? -dx : 0)) / sel.w;
            const sy = (ch0 + (b ? dy : t ? -dy : 0)) / sel.h;
            const horiz = l || r, vert = t || b;
            scale = Math.min(Math.max(horiz && vert ? Math.max(sx, sy) : horiz ? sx : sy,
                MIN_THUMB / Math.min(sel.w, sel.h)), MAX_SCALE);
            moveTo(l ? drag.fx + cw0 - sel.w * scale : drag.fx,
                t ? drag.fy + ch0 - sel.h * scale : drag.fy);
            return Clutter.EVENT_STOP;
        });
        on('button-release-event', () => {
            if (!drag)
                return Clutter.EVENT_PROPAGATE;
            drag.grab.dismiss();
            drag = null;
            setCursor(Clutter.CursorType.DEFAULT);
            return Clutter.EVENT_STOP;
        });
        on('leave-event', () => {
            if (!drag)
                setCursor(Clutter.CursorType.DEFAULT);
        });

        this._cropped.set(win, {
            wasAbove, chrome, layout,
            dispose: () => {
                disposed = true;
                if (fixId)
                    GLib.source_remove(fixId);
                drag?.grab.dismiss();
                bar.disconnect();
                chrome.destroy();
            },
            ids: [
                win.connect('size-changed', layout),
                win.connect('position-changed', layout),
                win.connect('notify::minimized', layout),
                win.connect('unmanaged', () => this._uncrop(win)),
            ],
            actorIds: [
                actor.connect('notify::visible', layout),
                actor.connect('notify::scale-x', restoreTransform),
                actor.connect('notify::translation-x', restoreTransform),
                actor.connect('notify::opacity', restoreTransform),
            ],
        });
    }

    _uncrop(win) {
        const c = this._cropped.get(win);
        if (!c)
            return;
        this._cropped.delete(win);
        c.ids.forEach(id => win.disconnect(id));
        c.dispose();
        const actor = win.get_compositor_private();
        if (actor) {
            c.actorIds.forEach(id => actor.disconnect(id));
            actor.remove_clip();
            actor.set_scale(1, 1);
            actor.set_translation(0, 0, 0);
            actor.opacity = 255;
            if (!c.wasAbove)
                win.unmake_above();
        }
    }
}
