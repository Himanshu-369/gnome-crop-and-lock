# Simple test window: 4 coloured quadrants so crops are easy to verify in screenshots.
import gi
gi.require_version('Gtk', '3.0')
from gi.repository import Gtk
w = Gtk.Window(title='croptest')
w.set_default_size(600, 400)
da = Gtk.DrawingArea()
def draw(widget, cr):
    a = widget.get_allocation()
    for i, (r, g, b) in enumerate([(1, 0, 0), (0, 1, 0), (0, 0, 1), (1, 1, 0)]):
        cr.set_source_rgb(r, g, b)
        cr.rectangle((i % 2) * a.width / 2, (i // 2) * a.height / 2, a.width / 2, a.height / 2)
        cr.fill()
da.connect('draw', draw)
# Log clicks (drawing-area coords) so tests can check input lands where it is drawn.
import os
from gi.repository import Gdk
da.add_events(Gdk.EventMask.BUTTON_PRESS_MASK)
def pressed(widget, ev):
    with open(os.environ.get('CLICKLOG', '/dev/null'), 'a') as f:
        f.write(f'{ev.x:.1f} {ev.y:.1f}\n')
da.connect('button-press-event', pressed)
w.add(da)
w.connect('destroy', Gtk.main_quit)
w.show_all()
Gtk.main()
