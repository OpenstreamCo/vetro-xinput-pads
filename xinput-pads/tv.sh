#!/bin/sh
# XInput pads (Vetro Shard): tv.sh <check|apply|remove> [vid:pid ...]
#
# The TV's kernel has the xpad driver (Xbox 360 and Xbox One pads over USB), but its table only knows a fixed list of
# USB ids. A controller in XInput mode with another id, such as a GameSir receiver (3537:1040), gets no driver at all.
# The kernel lets anyone with root add an id to a driver at run time (new_id): xpad then takes the pad as a standard
# Xbox 360 pad, with analog triggers, D-pad, Guide and rumble. The id lasts until the TV restarts.
#
#   check   prints the state: is xpad loaded, which ids it was given, the interfaces of those devices
#   apply   gives xpad the ids it doesn't have yet (vendor-class interfaces only), then prints the state
#   remove  takes the ids back and releases those devices from xpad, then prints the state
#
# Output lines are tab-separated: "xpad loaded|missing", "id <vid:pid> registered|absent",
# "iface <name> <vid:pid> <class/subclass/protocol> <driver|-> <event node|-> <product> <input name|->", "did <text>".
set -u
mode=${1:-check}
[ $# -gt 0 ] && shift
# Tests point VETRO_XPAD_ROOT at a fake /sys; on the TV it is empty.
R=${VETRO_XPAD_ROOT:-}
X=$R/sys/bus/usb/drivers/xpad
D=$R/sys/bus/usb/devices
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

load() {
  [ -d $X ] && return 0
  modprobe xpad 2>/dev/null || insmod "$R/lib/modules/$(uname -r)/kernel/drivers/input/joystick/xpad.ko" 2>/dev/null
  [ -d $X ] && did "loaded the xpad module"
}

state() {
  if [ -d $X ]; then printf 'xpad\tloaded\n'; else printf 'xpad\tmissing\n'; fi
  for id in $IDS; do
    if registered "$id"; then printf 'id\t%s\tregistered\n' "$id"; else printf 'id\t%s\tabsent\n' "$id"; fi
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

# xpad takes any vendor-class interface with two endpoints. When one of these devices has its pad interface
# (ff/5d/01, the Xbox 360 one) bound to xpad and another interface bound too, the other one is let go: it would show
# up as a second pad that never moves.
strays() {
  for i in $X/*:*; do
    [ -L "$i" ] || continue
    n=${i##*/}; d=$D/${n%%:*}
    ours "$(cat "$d/idVendor"):$(cat "$d/idProduct")" || continue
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
    load
    if [ -d $X ]; then
      for id in $IDS; do
        registered "$id" && continue
        if echo "${id%:*} ${id#*:} ff" > $X/new_id 2>/dev/null; then did "gave xpad $id"; else did "xpad refused $id"; fi
      done
      sleep 1
      strays
    else
      did "no xpad driver on this TV"
    fi
    ;;
  remove)
    for id in $IDS; do
      k=0
      while registered "$id" && [ $k -lt 8 ]; do echo "${id%:*} ${id#*:}" > $X/remove_id 2>/dev/null; k=$((k + 1)); done
      [ $k -gt 0 ] && did "took $id back from xpad"
    done
    for i in $X/*:*; do
      [ -L "$i" ] || continue
      n=${i##*/}; d=$D/${n%%:*}
      ours "$(cat "$d/idVendor"):$(cat "$d/idProduct")" || continue
      echo "$n" > $X/unbind 2>/dev/null && did "released $n"
    done
    ;;
  *) echo "usage: tv.sh check|apply|remove [vid:pid ...]" >&2; exit 2 ;;
esac
state
