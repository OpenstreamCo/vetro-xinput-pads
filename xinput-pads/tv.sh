#!/bin/sh
# XInput pads (Vetro Shard): tv.sh <check|apply|remove> [vid:pid ...]
#
# The TV's kernel has the xpad driver (Xbox 360 and Xbox One pads over USB), but its table only knows a fixed list of
# USB ids. A controller in XInput mode with another id, such as a GameSir receiver (3537:1040), gets no driver at all.
# The kernel lets anyone with root add an id to a driver at run time (new_id): xpad then takes the pad as a standard
# Xbox 360 pad, with analog triggers, D-pad, Guide and rumble. The id lasts until the TV restarts.
#
#   check   prints the state and changes nothing
#   apply   gives xpad the ids it doesn't drive yet (vendor-class interfaces only), notes each one it gives in $ADDED,
#           then prints the state. An id xpad already drives by itself, or that something else gave it, is left alone.
#   remove  takes back only the ids noted in $ADDED and lets go of the devices xpad took through them, then has the
#           kernel match those devices again, so a driver that takes them by itself still does. Then prints the state.
#
# Output lines are tab-separated: "xpad loaded|missing", "id <vid:pid> added|builtin|other|absent",
# "iface <name> <vid:pid> <class/subclass/protocol> <driver|-> <event node|-> <product> <input name|->", "did <text>".
#   added    given to xpad by this Shard        builtin  xpad drives it by itself (its own table)
#   other    in new_id, not given by this Shard  absent   not given
set -u
mode=${1:-check}
[ $# -gt 0 ] && shift
# Tests point VETRO_XPAD_ROOT at a fake root; on the TV it is empty, so these are the real paths.
R=${VETRO_XPAD_ROOT:-}
X=$R/sys/bus/usb/drivers/xpad
D=$R/sys/bus/usb/devices
PROBE=$R/sys/bus/usb/drivers_probe
# The ids this Shard gave xpad since the TV started, one per line. The TV empties /tmp at every restart, as the kernel
# forgets new_id.
ADDED=$R/tmp/vetro-xinput-pads.added
IDS=""
for a in "$@"; do
  case $a in
    [0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]:[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F])
      IDS="$IDS $(echo "$a" | tr 'A-F' 'a-f')" ;;
    *) echo "did	ignored a bad id: $a" ;;
  esac
done

did() { printf 'did\t%s\n' "$1"; }

# new_id lists the ids added at run time, one per line: "3537 1040 ff".
registered() { [ -r $X/new_id ] && grep -q "^${1%:*} ${1#*:}" $X/new_id 2>/dev/null; }

ours() { for x in $IDS; do [ "$x" = "$1" ] && return 0; done; return 1; }

noted() { [ -r "$ADDED" ] && grep -qxF "$1" "$ADDED" 2>/dev/null; }
note() { echo "$1" >> "$ADDED" 2>/dev/null; }
unnote() {
  [ -r "$ADDED" ] || return 0
  grep -vxF "$1" "$ADDED" > "$ADDED.new" 2>/dev/null
  mv -f "$ADDED.new" "$ADDED" 2>/dev/null
}

devid() { echo "$(cat "$1/idVendor" 2>/dev/null):$(cat "$1/idProduct" 2>/dev/null)"; }

# xpad's own table lists the id, or the whole maker for the Xbox 360 pad interface ("p*"). It is in the kernel's
# modules.alias, when the TV has one: "alias usb:v045Ep028Ed*dc*dsc*dp*ic*isc*ip*in* xpad".
intable() {
  k=$(uname -r 2>/dev/null)
  v=$(echo "${1%:*}" | tr 'a-f' 'A-F'); p=$(echo "${1#*:}" | tr 'a-f' 'A-F')
  for a in "$R/lib/modules/$k/modules.alias" "$R/usr/lib/modules/$k/modules.alias"; do
    [ -r "$a" ] || continue
    grep -e "^alias usb:v${v}p${p}d" -e "^alias usb:v${v}p\*d" "$a" 2>/dev/null | grep -q ' xpad$'
    return
  done
  return 1
}

# xpad drives the id by itself: its table lists it, or a device with this id is bound to xpad although nobody gave
# xpad the id at run time.
builtin() {
  intable "$1" && return 0
  registered "$1" && return 1
  for i in $X/*:*; do
    [ -L "$i" ] || continue
    n=${i##*/}
    [ "$(devid "$D/${n%%:*}")" = "$1" ] && return 0
  done
  return 1
}

load() {
  [ -d $X ] && return 0
  modprobe xpad 2>/dev/null || insmod "$R/lib/modules/$(uname -r)/kernel/drivers/input/joystick/xpad.ko" 2>/dev/null
  [ -d $X ] && did "loaded the xpad module"
}

state() {
  if [ -d $X ]; then printf 'xpad\tloaded\n'; else printf 'xpad\tmissing\n'; fi
  for id in $IDS; do
    if registered "$id"; then
      if noted "$id"; then s=added; else s=other; fi
    elif [ -d $X ] && builtin "$id"; then s=builtin
    else s=absent
    fi
    printf 'id\t%s\t%s\n' "$id" "$s"
  done
  for i in $D/*:*; do
    [ -f "$i/bInterfaceClass" ] || continue
    d=${i%%:*}
    v=$(cat "$d/idVendor" 2>/dev/null) || continue
    p=$(cat "$d/idProduct" 2>/dev/null) || continue
    drv=-
    [ -L "$i/driver" ] && drv=$(basename "$(readlink "$i/driver")")
    show=0
    [ "$drv" = xpad ] && show=1
    # Same maker as one of the ids: the receiver in another mode, or with no pad connected, is shown too.
    for x in $IDS; do [ "$v" = "${x%:*}" ] && show=1; done
    [ $show = 1 ] || continue
    ev=-; name=-
    for e in "$i"/input/input*/event* "$i"/*/input/input*/event*; do [ -e "$e" ] && ev=$(basename "$e") && name=$(cat "${e%/*}/name" 2>/dev/null | tr '\t\n' '  ' | sed 's/ *$//'); done
    prod=$(cat "$d/product" 2>/dev/null | tr '\t\n' '  ' | sed 's/ *$//')
    printf 'iface\t%s\t%s:%s\t%s/%s/%s\t%s\t%s\t%s\t%s\n' "${i##*/}" "$v" "$p" \
      "$(cat "$i/bInterfaceClass")" "$(cat "$i/bInterfaceSubClass")" "$(cat "$i/bInterfaceProtocol")" "$drv" "$ev" "${prod:--}" "${name:--}"
  done
}

# xpad takes any vendor-class interface with two endpoints. When a device with an id this Shard gave has its pad
# interface (ff/5d/01, the Xbox 360 one) bound to xpad and another interface bound too, the other one is let go: it
# would show up as a second pad that never moves.
strays() {
  for i in $X/*:*; do
    [ -L "$i" ] || continue
    n=${i##*/}
    id=$(devid "$D/${n%%:*}")
    ours "$id" && noted "$id" || continue
    [ "$(cat "$i/bInterfaceSubClass")/$(cat "$i/bInterfaceProtocol")" = 5d/01 ] && continue
    pad=0
    for j in $X/"${n%%:*}":*; do
      [ -L "$j" ] && [ "$(cat "$j/bInterfaceSubClass")/$(cat "$j/bInterfaceProtocol")" = 5d/01 ] && pad=1
    done
    if [ $pad = 1 ] && echo "$n" > $X/unbind 2>/dev/null; then did "let go of $n, not the pad interface"; fi
  done
}

case $mode in
  check) ;;
  apply)
    # No ids: nothing to give, so not even the module is loaded.
    if [ -n "$IDS" ]; then
      load
      if [ -d $X ]; then
        gave=0
        for id in $IDS; do
          registered "$id" && continue
          builtin "$id" && continue
          # Noted first: an id this Shard can't remember is an id it couldn't take back, so it isn't given.
          if ! note "$id"; then did "could not write $ADDED, so $id was not given"; continue; fi
          if echo "${id%:*} ${id#*:} ff" > $X/new_id 2>/dev/null; then did "gave xpad $id"; gave=1
          else unnote "$id"; did "xpad refused $id"
          fi
        done
        # The kernel binds the devices right after new_id; a second is plenty before looking for strays.
        [ $gave = 1 ] && sleep 1
        strays
      else
        did "no xpad driver on this TV"
      fi
    fi
    ;;
  remove)
    for id in $IDS; do
      if ! noted "$id"; then
        registered "$id" && did "left $id alone: this Shard did not give it to xpad"
        continue
      fi
      k=0
      while registered "$id" && [ $k -lt 8 ]; do echo "${id%:*} ${id#*:}" > $X/remove_id 2>/dev/null; k=$((k + 1)); done
      [ $k -gt 0 ] && did "took $id back from xpad"
      for i in $X/*:*; do
        [ -L "$i" ] || continue
        n=${i##*/}
        [ "$(devid "$D/${n%%:*}")" = "$id" ] || continue
        echo "$n" > $X/unbind 2>/dev/null || continue
        # Matched again: a driver that takes the interface by itself (xpad's own table included) gets it back.
        echo "$n" > $PROBE 2>/dev/null
        if [ -L "$D/$n/driver" ]; then did "released $n, now with $(basename "$(readlink "$D/$n/driver")")"
        else did "released $n"
        fi
      done
      registered "$id" || unnote "$id"
    done
    ;;
  *) echo "usage: tv.sh check|apply|remove [vid:pid ...]" >&2; exit 2 ;;
esac
state
