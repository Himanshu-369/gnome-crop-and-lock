#!/bin/sh
# Starts an isolated headless GNOME Shell (own HOME/dbus/runtime dir) with both extensions loaded.
set -e
T=${T:-/tmp/croplock-testbed-$(id -un)}
HERE="$(cd "$(dirname "$0")" && pwd)"
# Clean up a previous run: FUSE mounts (doc portal, gvfs) and leftover session processes.
for p in $(pgrep -u "$(id -u)"); do grep -qz "XDG_RUNTIME_DIR=$T/run" /proc/$p/environ 2>/dev/null && kill $p; done
grep "$T" /proc/mounts | awk '{print $2}' | while read m; do fusermount3 -u "$m" 2>/dev/null || fusermount -u "$m"; done
rm -rf "$T"; mkdir -p "$T/home/.local/share/gnome-shell/extensions" "$T/run"; chmod 700 "$T/run"
cp -r "$HERE/../crop-lock@local" "$HERE/testhook@local" "$T/home/.local/share/gnome-shell/extensions/"
export HOME="$T/home" XDG_CONFIG_HOME="$T/home/.config" XDG_DATA_HOME="$T/home/.local/share" \
       XDG_CACHE_HOME="$T/home/.cache" XDG_RUNTIME_DIR="$T/run" XDG_SESSION_TYPE=wayland
unset DISPLAY WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS
exec dbus-run-session -- sh -c '
  echo "$DBUS_SESSION_BUS_ADDRESS" > "$XDG_RUNTIME_DIR/bus_addr"
  gsettings set org.gnome.shell enabled-extensions "[\"testhook@local\", \"crop-lock@local\"]"
  gsettings set org.gnome.shell disable-user-extensions false
  gsettings set org.gnome.shell welcome-dialog-last-shown-version "999"
  exec gnome-shell --headless --wayland --no-x11 --virtual-monitor 1280x800 --wayland-display wayland-test
'
