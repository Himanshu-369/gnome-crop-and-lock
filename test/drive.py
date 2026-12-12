"""Drives the isolated test shell: launches a window, presses hotkeys, drags, checks state.
Usage: python3 drive.py   (run_shell.sh must be running)"""
import json, os, subprocess, sys, time
T = os.environ.get('T', '/tmp/croplock-testbed-' + __import__('getpass').getuser())
HERE = os.path.dirname(os.path.abspath(__file__))
BUS = open(f'{T}/run/bus_addr').read().strip()
ENV = dict(os.environ, DBUS_SESSION_BUS_ADDRESS=BUS, XDG_RUNTIME_DIR=f'{T}/run',
           WAYLAND_DISPLAY='wayland-test', GDK_BACKEND='wayland')
ENV.pop('DISPLAY', None)
CLICKLOG = f'{T}/clicks.log'
ENV['CLICKLOG'] = CLICKLOG

def ev(js):
    out = subprocess.run(['gdbus', 'call', '--session', '--dest', 'org.gnome.Shell', '--object-path',
                          '/org/gnome/Shell', '--method', 'org.gnome.Shell.Eval', js],
                         env=ENV, capture_output=True, text=True, timeout=10).stdout.strip()
    ok = out.startswith('(true')
    val = out[out.find(', ') + 2:-1].strip("'")
    if not ok:
        raise RuntimeError(f'eval failed: {js[:80]} -> {out}')
    return json.loads(val) if val else None

def shot(name):
    path = f'{HERE}/shots/{name}.png'
    os.makedirs(f'{HERE}/shots', exist_ok=True)
    subprocess.run(['gdbus', 'call', '--session', '--dest', 'org.gnome.Shell.Screenshot', '--object-path',
                    '/org/gnome/Shell/Screenshot', '--method', 'org.gnome.Shell.Screenshot.Screenshot',
                    'false', 'false', path], env=ENV, capture_output=True, timeout=10)
    return path

K = {'super': 'Super_L', 'ctrl': 'Control_L', 'shift': 'Shift_L', 'esc': 'Escape'}
def keys(*names):
    syms = [f'TH.Clutter.KEY_{K.get(n, n)}' for n in names]
    js = ''.join(f'TH.kb.notify_keyval(0,{s},TH.Clutter.KeyState.PRESSED);' for s in syms)
    js += ''.join(f'TH.kb.notify_keyval(0,{s},TH.Clutter.KeyState.RELEASED);' for s in reversed(syms))
    ev(js + '0'); time.sleep(0.4)

def move(x, y): ev(f'TH.ptr.notify_absolute_motion(0,{x},{y});0'); time.sleep(0.05)
def button(b, down): ev(f'TH.ptr.notify_button(0,{b},TH.Clutter.ButtonState.{"PRESSED" if down else "RELEASED"});0'); time.sleep(0.1)
def drag(x1, y1, x2, y2, b=1):
    move(x1, y1); button(b, True)
    for i in range(1, 6): move(x1 + (x2 - x1) * i // 5, y1 + (y2 - y1) * i // 5)
    button(b, False); time.sleep(0.3)
def click(x, y, b=1): move(x, y); button(b, True); button(b, False); time.sleep(0.3)

STATE = '''(()=>{const M=TH.Main;const e=M.extensionManager.lookup("crop-lock@local");const o=e.stateObj;
const w=global.display.focus_window;const r=w?w.get_frame_rect():null;
return ({ext:e.state,err:String(e.error||""),modal:M.modalCount,mode:M.actionMode,
 selecting:!!(o&&o._cancelSelect),thumbs:o&&o._thumbs?[...o._thumbs].map(t=>[t.x,t.y,t.width,t.height]):null,
 content:o&&o._thumbs?[...o._thumbs].map(t=>{const c=t._cropContent;const [x,y]=c.get_transformed_position();return [Math.round(x),Math.round(y),c.width,c.height];}):null,
 cropped:o&&o._cropped?o._cropped.size:null,
 chromes:o&&o._cropped?[...o._cropped.values()].map(c=>[c.chrome.x,c.chrome.y,c.chrome.width,c.chrome.height,c.chrome.visible]):null,
 focus:w?w.get_title():null,rect:r?[r.x,r.y,r.width,r.height]:null,
 clip:w&&w.get_compositor_private().has_clip?w.get_compositor_private().get_clip():null,
 above:w?w.is_above():null});})()'''
def state(): return ev(STATE)

def launch_window():
    subprocess.Popen([sys.executable, f'{HERE}/testwin.py'], env=ENV,
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(40):
        time.sleep(0.25)
        s = state()
        if s['focus'] == 'croptest':
            return s
    raise RuntimeError(f'test window never focused: {state()}')

def pixel(path, x, y):
    import gi
    gi.require_version('GdkPixbuf', '2.0')
    from gi.repository import GdkPixbuf
    pb = GdkPixbuf.Pixbuf.new_from_file(path)
    n, st, px = pb.get_n_channels(), pb.get_rowstride(), pb.get_pixels()
    i = y * st + x * n
    return tuple(px[i:i + 3])

COLORS = {'red': (255, 0, 0), 'green': (0, 255, 0), 'blue': (0, 0, 255), 'yellow': (255, 255, 0)}
def is_color(rgb, name):
    return all(abs(a - b) < 40 for a, b in zip(rgb, COLORS[name]))

def picked_is_window(x, y):
    """True if the window under the pointer at (x, y) is the focused test window (input hit-test)."""
    return ev(f'''(()=>{{let a=global.stage.get_actor_at_pos(TH.Clutter.PickMode.REACTIVE,{x},{y});
      const w=global.display.focus_window.get_compositor_private();
      while(a){{if(a===w)return true;a=a.get_parent();}}return false;}})()''')

def last_click():
    """Last click position the test window received, in its drawing-area coordinates."""
    with open(CLICKLOG) as f:
        x, y = f.read().split('\n')[-2].split()
    return float(x), float(y)
