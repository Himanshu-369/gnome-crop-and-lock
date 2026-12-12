"""End-to-end test of crop-lock in an isolated headless GNOME Shell.
Run: ./run_shell.sh &   then   python3 test_croplock.py"""
import time
from drive import *

def wait_idle(s):
    assert s['modal'] == 0 and s['mode'] == 1 and not s['selecting'], f'input still grabbed: {s}'

def win_rect():
    return state()['rect']

def start_sel(mode_key):
    keys('super', 'ctrl', 'shift', mode_key)
    s = state()
    assert s['selecting'] and s['modal'] == 1, f'selection did not start: {s}'

launch_window()
x, y, w, h = win_rect()
print('window', x, y, w, h)

# 1. Esc cancels
start_sel('t'); keys('esc'); wait_idle(state()); print('PASS esc cancels')
# 2. hotkey again cancels
start_sel('t'); keys('super', 'ctrl', 'shift', 't'); wait_idle(state()); print('PASS hotkey again cancels')
# 3. right click cancels
start_sel('r'); click(x + 100, y + 100, 3); wait_idle(state()); print('PASS right-click cancels')
# 4. tiny click = no crop, but no freeze
start_sel('t'); click(x + 100, y + 100); s = state(); wait_idle(s)
assert s['thumbs'] == [], s; print('PASS tiny selection ignored')

# 5. thumbnail: framed window whose content sits exactly over the selection
start_sel('t'); shot('1_selecting')
drag(x + 50, y + 80, x + 350, y + 280); s = state(); wait_idle(s)
assert len(s['thumbs']) == 1, s
cx, cy, cw, ch = s['content'][0]
assert (cx, cy, cw, ch) == (x + 50, y + 80, 300, 200), s
fx, fy, fw, fh = s['thumbs'][0]
assert fw > cw and fh > ch and fy < cy, f'no frame/title bar: {s}'
TITLE = cy - fy
print('PASS thumbnail created with frame', s['thumbs'][0], 'content', s['content'][0])

def check_content(p, c, label):
    """Content shows the selected region (straddles all four quadrants), scaled."""
    cx, cy, cw, ch = c
    for (fx_, fy_), col in {(0.08, 0.12): 'red', (0.92, 0.12): 'green', (0.08, 0.88): 'blue', (0.92, 0.88): 'yellow'}.items():
        px_ = pixel(p, int(cx + cw * fx_), int(cy + ch * fy_))
        assert is_color(px_, col), (label, fx_, fy_, col, px_)

# 6. move source window: thumbnail keeps the same region
ev('global.display.focus_window.move_frame(true, 700, 400);0'); time.sleep(0.5)
check_content(shot('3_window_moved'), state()['content'][0], 'after window move')
print('PASS source window moved, thumbnail shows same region')

# 7. drag by title bar
s = state(); fx, fy, fw, fh = s['thumbs'][0]
drag(fx + 40, fy + TITLE // 2, fx + 40 - 250, fy + TITLE // 2 + 300); s = state(); wait_idle(s)
assert s['thumbs'][0][:2] == [fx - 250, fy + 300], s
print('PASS moved by title bar', s['thumbs'][0])

# 8. resize from bottom-right corner: grows, aspect ratio kept, top-left anchored
fx, fy, fw, fh = s['thumbs'][0]
drag(fx + fw - 3, fy + fh - 3, fx + fw - 3 + 150, fy + fh - 3 + 20); s = state(); wait_idle(s)
cx, cy, cw, ch = s['content'][0]
assert s['thumbs'][0][:2] == [fx, fy] and cw == 450 and ch == 300, s
check_content(shot('5_resized_corner'), s['content'][0], 'corner resize')
print('PASS corner resize', s['thumbs'][0], s['content'][0])

# 9. resize from left edge: shrinks, right edge anchored
fx, fy, fw, fh = s['thumbs'][0]
drag(fx + 2, fy + fh // 2, fx + 2 + 150, fy + fh // 2); s = state(); wait_idle(s)
nx, ny, nw, nh = s['thumbs'][0]
assert s['content'][0][2:] == [300, 200] and nx + nw == fx + fw, s
print('PASS left-edge resize', s['thumbs'][0], s['content'][0])

# 10. cursor changes over resize border
move(nx + nw - 2, ny + nh - 2)
cur = ev('[...TH.Main.extensionManager.lookup("crop-lock@local").stateObj._thumbs][0].get_cursor_type()')
assert cur == ev('TH.Clutter.CursorType.NWSE_RESIZE'), cur
print('PASS resize cursor')

# 11. scroll still resizes
move(nx + nw // 2, ny + nh // 2)
for _ in range(3):
    ev('TH.ptr.notify_discrete_scroll(0, TH.Clutter.ScrollDirection.UP, TH.Clutter.ScrollSource.WHEEL);0'); time.sleep(0.1)
s = state(); assert s['content'][0][2] > 300, s; print('PASS scroll resize', s['content'][0])
shot('6_framed')

# 12. close button in title bar
nx, ny, nw, nh = s['thumbs'][0]
click(nx + nw - 6 - 12, ny + TITLE // 2); s = state()
assert s['thumbs'] == [], s; print('PASS close button')

# 13. source window closes -> thumbnail goes away
x, y, w, h = win_rect()
start_sel('t'); drag(x + 20, y + 60, x + 220, y + 200)
assert len(state()['thumbs']) == 1
ev('global.display.focus_window.delete(0);0'); time.sleep(1)
s = state(); assert s['thumbs'] == [], s; print('PASS thumbnail removed with source window')

# 11. reparent (crop window itself) + restore
launch_window(); x, y, w, h = win_rect()
start_sel('r'); drag(x + 100, y + 100, x + 400, y + 300); s = state(); wait_idle(s)
assert s['cropped'] == 1 and s['above'] and s['clip'] and s['clip'][2:] == [300, 200], s
p = shot('4_reparent')
# Crop is window-local (100,100)-(400,300). Content starts ~37px below the frame top (title bar).
inside = (x + 110, y + 110); outside = (x + 500, y + 380)
assert pixel(p, *inside) != (255, 255, 255) and max(pixel(p, *inside)) > 200, pixel(p, *inside)
assert max(pixel(p, *outside)) < 120, f'area outside crop not cleared: {pixel(p, *outside)}'
assert picked_is_window(*inside) and not picked_is_window(*outside), 'input not clipped'
print('PASS reparent crop: paint + input clipped', s['clip'])
# frame around the crop: title bar above, borders around, hole over the crop
assert s['chromes'] == [[x + 100 - 6, y + 100 - 34, 312, 240, True]], s
assert max(pixel(p, x + 100 + 40, y + 100 - 30)) < 80, f'no title bar: {pixel(p, x + 140, y + 70)}'
print('PASS reparent frame', s['chromes'])

def crop_content(s):
    cx, cy, cw, ch, _ = s['chromes'][0]
    return [cx + 6, cy + 34, cw - 12, ch - 40]

# drag title bar: real window moves with it, crop region unchanged
cx, cy = s['chromes'][0][:2]
drag(cx + 60, cy + 17, cx + 60 + 200, cy + 17 - 50); s = state(); wait_idle(s)
assert s['rect'][:2] == [x + 200, y - 50] and s['chromes'][0][:2] == [cx + 200, cy - 50], s
assert s['clip'][2:] == [300, 200], s
check_content(shot('7_reparent_moved'), crop_content(s), 'reparent move')
print('PASS reparent moved by title bar', s['rect'], s['chromes'])

# reference click at unscaled size: where does a point in the crop land in the app?
c = crop_content(s)
click(c[0] + 60, c[1] + 50); ref = last_click()
orig_size = s['rect'][2:]

# right edge: the view scales up 1.5x, aspect kept; the real window keeps its size
cx, cy, cw, ch, _ = s['chromes'][0]
drag(cx + cw - 2, cy + ch // 2, cx + cw - 2 + 150, cy + ch // 2); s = state(); wait_idle(s)
assert s['chromes'][0][2:4] == [450 + 12, 300 + 40] and s['chromes'][0][:2] == [cx, cy], s
assert s['rect'][2:] == orig_size, f'original window was resized: {s}'
check_content(shot('8_reparent_scaled'), crop_content(s), 'reparent scaled')
print('PASS reparent right-edge resize scales view', s['chromes'][0])

# input still maps correctly through the scale
c = crop_content(s)
click(c[0] + 60 * 1.5, c[1] + 50 * 1.5); got = last_click()
assert abs(got[0] - ref[0]) <= 2 and abs(got[1] - ref[1]) <= 2, (ref, got)
print('PASS click lands on same app pixel after scaling', ref, got)

# top-left corner: shrinks back, bottom-right corner of the frame stays put
cx, cy, cw, ch, _ = s['chromes'][0]
drag(cx + 2, cy + 2, cx + 2 + 150, cy + 2 + 100); s = state(); wait_idle(s)
nx, ny, nw, nh, _ = s['chromes'][0]
assert (nw, nh) == (300 + 12, 200 + 40), s
assert abs((nx + nw) - (cx + cw)) <= 1 and abs((ny + nh) - (cy + ch)) <= 1, s
assert s['rect'][2:] == orig_size, s
check_content(shot('9_reparent_shrunk'), crop_content(s), 'reparent shrunk')
print('PASS reparent corner resize anchored', s['chromes'][0])

# scale survives minimize/unminimize animations
cx, cy, cw, ch, _ = s['chromes'][0]
drag(cx + cw - 2, cy + ch - 2, cx + cw - 2 + 60, cy + ch - 2 + 40); s = state(); wait_idle(s)
before = s['chromes'][0][2:4]
ev('global.display.focus_window.minimize();0'); time.sleep(0.8)
ev('(()=>{const w=[...TH.Main.extensionManager.lookup("crop-lock@local").stateObj._cropped.keys()][0];w.unminimize();w.activate(0);return 0})()'); time.sleep(1.2)
s = state(); assert s['chromes'][0][2:4] == before, (before, s)
assert ev('global.display.focus_window.get_compositor_private().scale_x') > 1.01, 'scale lost'
check_content(shot('10_after_unminimize'), crop_content(s), 'after unminimize')
print('PASS scale survives minimize', s['chromes'][0])

# drag frame where Mutter will not put the real window (past right screen edge): frame follows
# the pointer exactly, content and input still correct via the visual offset
cx, cy, cw, ch, _ = s['chromes'][0]
drag(cx + 40, cy + 17, 1280 - cw - 20 + 40, 300 + 17); s = state(); wait_idle(s)
assert s['chromes'][0][:2] == [1280 - cw - 20, 300], s
check_content(shot('11_past_edge'), crop_content(s), 'past screen edge')
c = crop_content(s); sc = c[2] / 300
click(c[0] + 60 * sc, c[1] + 50 * sc); got = last_click()
assert abs(got[0] - ref[0]) <= 2 and abs(got[1] - ref[1]) <= 2, (ref, got)
p = shot('11_past_edge')
rx, ry, rw, rh = s['rect']
for pt in [(rx + 10, ry + rh - 10), (rx + 10, ry + 10)]:
    assert max(pixel(p, *pt)) < 120, f'garbage where hidden window sits {pt}: {pixel(p, *pt)}'
print('PASS frame placed past window constraints, input still maps, no garbage', s['chromes'][0], s['rect'])

# clicks inside the crop still reach the window; resize cursor on border
c = crop_content(s)
assert picked_is_window(c[0] + 20, c[1] + 20), 'crop content not clickable'
cx, cy, cw, ch, _ = s['chromes'][0]
move(cx + cw - 2, cy + ch // 2)
cur = ev('[...TH.Main.extensionManager.lookup("crop-lock@local").stateObj._cropped.values()][0].chrome.get_children()[2].get_cursor_type()')
assert cur == ev('TH.Clutter.CursorType.EW_RESIZE'), cur
print('PASS reparent content clickable, resize cursor')

# minimize hides the frame, unminimize shows it
ev('global.display.focus_window.minimize();0'); time.sleep(0.5)
assert ev('[...TH.Main.extensionManager.lookup("crop-lock@local").stateObj._cropped.values()][0].chrome.visible') is False
ev('(()=>{const w=[...TH.Main.extensionManager.lookup("crop-lock@local").stateObj._cropped.keys()][0];w.unminimize();w.activate(0);return 0})()'); time.sleep(0.8)
assert state()['chromes'][0][4] is True, state()
print('PASS frame hides with minimized window')

# x restores the window
s = state(); cx, cy, cw, ch, _ = s['chromes'][0]
click(cx + cw - 6 - 12, cy + 17); s = state()
assert s['cropped'] == 0 and not s['above'] and not s['clip'] and s['chromes'] == [], s
assert ev('global.display.focus_window.get_compositor_private().scale_x') == 1, 'scale not reset'
print('PASS reparent x restores window')

# hotkey again also restores
x, y, w, h = win_rect()
start_sel('r'); drag(x + 100, y + 100, x + 400, y + 300); assert state()['cropped'] == 1
keys('super', 'ctrl', 'shift', 'r'); s = state()
assert s['cropped'] == 0 and not s['above'] and not s['clip'] and s['chromes'] == [], s
print('PASS reparent hotkey restores')

# 12. disable with live thumbnail + crop cleans up everything
start_sel('t'); drag(x + 50, y + 80, x + 250, y + 200)
start_sel('r'); drag(x + 100, y + 100, x + 400, y + 300)
ev('TH.Main.extensionManager.disableExtension("crop-lock@local");0'); time.sleep(0.5)
s = ev('(()=>{const w=global.display.focus_window;return {modal:TH.Main.modalCount,clip:w.get_compositor_private().has_clip,above:w.is_above()}})()')
assert s == {'modal': 0, 'clip': False, 'above': False}, s
assert ev('global.top_window_group.get_n_children()+0')>=0  # shell alive
ev('TH.Main.extensionManager.enableExtension("crop-lock@local");0'); time.sleep(0.5)
print('PASS disable cleans up')

# 13. timeout releases a forgotten selection
start_sel('t'); print('waiting 31s for selection timeout...'); time.sleep(31)
wait_idle(state()); print('PASS selection timeout')
print('ALL PASS')
