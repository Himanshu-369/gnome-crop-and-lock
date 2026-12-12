#!/bin/sh
# Evaluate JS inside the test shell. Usage: ev.sh 'expr'
T=${T:-/tmp/croplock-testbed-$(id -un)}
DBUS_SESSION_BUS_ADDRESS=$(cat "$T/run/bus_addr") gdbus call --session --dest org.gnome.Shell \
  --object-path /org/gnome/Shell --method org.gnome.Shell.Eval "$1"
