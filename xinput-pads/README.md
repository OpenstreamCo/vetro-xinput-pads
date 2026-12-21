# XInput pads

A Vetro Shard that makes controllers in **XInput mode** work on the TV when its kernel doesn't know their USB id.

The TV's kernel has `xpad`, the Linux driver for Xbox 360 and Xbox One pads, but it only takes the USB ids in its own
table. A controller in XInput mode with another id gets no driver at all and the TV doesn't see it. The GameSir
receivers are like this: in XInput mode they are `3537:1040`, an id that `xpad` doesn't have.

Linux lets root add an id to a driver while it runs (`/sys/bus/usb/drivers/xpad/new_id`). `xpad` then takes the
controller as a standard Xbox 360 pad, with analog triggers, D-pad, Guide and rumble. The TV gives the pad's node the
usual permissions (`0666`) and starts `gamepad-service`, so apps that read pads directly (Vibelight, for one) use it
like any Xbox pad. The kernel forgets the id at every restart, which is why the Shard gives it again after each boot.

## What it does

- **On:** 3 s after it starts and then every 30 s, it checks that `xpad` has each id in its list, and gives it the ones
  it is missing. If `xpad` is not loaded, it loads it (only when the list has ids).
- **Only ids `xpad` doesn't drive by itself:** an id in `xpad`'s own table, or with a plugged-in device that `xpad`
  already took without `new_id`, is left alone (shown as *xpad knows it already*). So is an id that something else put in
  `new_id`. The Shard notes each id it gives in `/tmp/vetro-xinput-pads.added`; an id it can't note isn't given.
- **Only vendor-class interfaces** (`ff`): the receiver's HID interfaces stay with their own driver. If `xpad` takes a
  second vendor interface of the same device besides the pad one (`ff/5d/01`), the Shard lets it go, so it doesn't
  show up as a second pad that never moves. This only happens for ids the Shard gave.
- **Off, or an id removed from the list:** it takes back from `xpad` only the ids it gave, lets go of the devices `xpad`
  took through them and has the kernel match those devices again, so a driver that takes them by itself still does.
  Ids it didn't give and the devices on them are not touched.
- **Page:** shows the controllers of those makers that are plugged in, with their mode, driver and input node, and the
  state of each id; you can add and remove ids there (`vendor:product` in hex).

The default list is `3537:1040` (GameSir receiver in XInput mode). Other pads in XInput mode that the TV ignores can be
added from the page: their id is in the table when they are plugged in.

## Commands it runs

All of them are in [`tv.sh`](tv.sh), as root, through Vetro's `exec` (10 s timeout), and only these:

| Command | Why |
| --- | --- |
| `sh -c "$(echo <tv.sh in base64> \| base64 -d)" vetro-xinput-pads <check\|apply\|remove> [vid:pid ...]` | how `index.js` runs `tv.sh`: `exec` takes one command line, and base64 carries the script without quoting problems. The ids are checked against `vvvv:pppp` (hex) in `index.js` and again in `tv.sh`, so nothing else reaches the shell |
| `tv.sh check` | when the page asks for the state, and after the list is saved with the Shard off. Reads only (the reads below) |
| `tv.sh apply` | 3 s after start, then every 30 s, and after the list is saved with the Shard on |
| `tv.sh remove` | when the Shard is switched off (the whole list) and after the list is saved (the ids that left it) |
| reads: `cat` of `/sys/bus/usb/devices/*` (`idVendor`, `idProduct`, `product`, interface class, subclass and protocol, input names), `readlink` and `basename` of the interfaces' `driver` links, `grep` of `/sys/bus/usb/drivers/xpad/new_id`, of `/tmp/vetro-xinput-pads.added` and of `modules.alias` (`/lib/modules/<kernel>/` or `/usr/lib/modules/<kernel>/`), `uname -r` for that folder; `tr`, `sed`, `printf` and `echo` to shape the output | the state and the page: which ids `xpad` has, which ones the Shard gave, which ones are in `xpad`'s own table, and the controllers plugged in. Every mode |
| `modprobe xpad`, or `insmod /lib/modules/<kernel>/kernel/drivers/input/joystick/xpad.ko` | `apply` only, when `xpad` isn't loaded and the list has ids |
| `echo "<vid>:<pid>" >> /tmp/vetro-xinput-pads.added` | `apply`, before giving an id: the Shard takes back only what it noted here |
| `echo "<vid> <pid> ff" > /sys/bus/usb/drivers/xpad/new_id` | `apply`, for an id that `new_id` doesn't list, that isn't in `xpad`'s table and with no device already bound to `xpad`. `ff`: vendor-class interfaces only |
| `sleep 1` | `apply`, only after a `new_id`: the kernel binds the devices first, then the Shard looks for a second vendor interface |
| `echo "<interface>" > /sys/bus/usb/drivers/xpad/unbind` | `apply`: a second vendor interface that `xpad` took next to the pad one (`ff/5d/01`) of a device with an id the Shard gave; it would be a pad that never moves |
| `echo "<vid> <pid>" > /sys/bus/usb/drivers/xpad/remove_id` (up to 8 times while `new_id` still lists it) | `remove`, for the ids the Shard noted |
| `echo "<interface>" > /sys/bus/usb/drivers/xpad/unbind`, then `echo "<interface>" > /sys/bus/usb/drivers_probe` | `remove`, for each interface `xpad` holds of a device with an id the Shard noted. `drivers_probe` has the kernel match the interface again, so a driver that takes it by itself (`xpad`'s own table included) gets it back |
| `grep -vxF "<vid>:<pid>"` into `/tmp/vetro-xinput-pads.added.new`, then `mv -f` over `/tmp/vetro-xinput-pads.added` | `remove`: forgets the id once `new_id` no longer lists it, or when `xpad` refused it in `apply` |

## Network

None. It sends nothing anywhere.

## Data it keeps

The list of ids, in `ctx.config`. The ids it gave since the TV started, in `/tmp/vetro-xinput-pads.added`, which goes
away at the next restart, as the ids in `new_id` do.

## Tested

**On a TV:** a Samsung TU55CU7105KXXC (Crystal UHD CU7105, 55", 2023) on Tizen 9.0 (firmware T-KSU2ECDEUC-0090, kernel 5.4.77, armv7l), Vetro 0.7.5, and a
GameSir T4 Lite with its 2.4 GHz receiver. Version 0.1.1's `tv.sh apply 3537:1040`, run by hand as root over SSH:

- before: the receiver in XInput mode had no driver;
- after: `xpad` took interface 0 (`ff/5d/01`) as "Generic X-Box pad" (`event17`, `js1`, `0666`, force feedback);
  interfaces 1 and 2 (HID media keyboard and vendor HID) stayed with `usbhid`; no extra pad;
- `new_id` listed `3537 1040 ff` once after several applies;
- an app that reads pads directly (Vibelight) used it as an Xbox pad with analog triggers and rumble.

**Not tried on a TV yet:** version 0.1.2 itself (the note in `/tmp`, leaving alone the ids `xpad` already drives,
`drivers_probe` after a release); installing the Shard through the dashboard and switching it on and off there;
`remove` on a real kernel; a TV without `xpad`, or without `modules.alias`; two receivers at once; controllers other
than the GameSir. These are tested only against a simulated TV: `tests/xinput-pads.test.cjs` (a fake `/sys` and fake
`modprobe`, `insmod`, `sleep` and `uname`, 11 cases), including an original Xbox 360 pad that stays untouched when its
id is added and removed.

## Build, install, test

See the [repository's README](../README.md#install). In the Vetro catalog, `node scripts/build.cjs` packs it and
`node --test tests/xinput-pads.test.cjs` runs the `tv.sh` tests.
