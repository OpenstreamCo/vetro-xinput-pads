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

- **On:** every 30 s it checks that `xpad` has each id in its list, and gives it the ones it is missing. If `xpad` is
  not loaded, it loads it.
- **Only vendor-class interfaces** (`ff`): the receiver's HID interface stays with its own driver. If `xpad` takes a
  second vendor interface of the same device besides the pad one (`ff/5d/01`), the Shard lets it go, so it doesn't
  show up as a second pad that never moves.
- **Off:** it takes the ids back from `xpad` and releases those devices. Nothing is left changed.
- **Page:** shows the controllers of those makers that are plugged in, with their mode, driver and input node; you can
  add and remove ids there (`vendor:product` in hex).

The default list is `3537:1040` (GameSir receiver in XInput mode). Other pads in XInput mode that the TV ignores can be
added from the page: their id is in the table when they are plugged in.

## Commands it runs

All of them are in `tv.sh`, as root, through Vetro's `exec`:

| | |
|---|---|
| read | `/sys/bus/usb/drivers/xpad/new_id`, and `/sys/bus/usb/devices/*` for the table |
| give an id | `echo "3537 1040 ff" > /sys/bus/usb/drivers/xpad/new_id` |
| take it back | `echo "3537 1040" > /sys/bus/usb/drivers/xpad/remove_id`, then `unbind` of the device's interfaces |
| load the driver | `modprobe xpad` (or `insmod` of the TV's own `xpad.ko`), only if it isn't loaded |

It doesn't use the network.

## Build

```
node <vetro>/app/scripts/vetro-plugin.cjs check xinput-pads
node <vetro>/app/scripts/vetro-plugin.cjs pack xinput-pads
```

Install the `.vplugin` from **Vetro Shards → Install from a file** (needs Developer mode) and switch it on.
