# XInput pads for Vetro

A [Vetro](https://github.com/andrearicci93/vetro-plugins) Shard that makes controllers in **XInput mode** work on a
Samsung TV when its kernel doesn't know their USB id. The first one it was made for is the **GameSir** 2.4 GHz
receiver (T4 Lite / Nova Lite), which in XInput mode is `3537:1040` and gets no driver on the TV at all.

With the Shard on, the receiver becomes a standard Xbox 360 pad: analog triggers, D-pad, Guide and **rumble**. The TV
gives the pad's node the usual permissions and starts its `gamepad-service`, so apps that read pads directly use it as
any Xbox pad. [Vibelight](https://github.com/OpenstreamCo/Vibelight-for-Tizen), for one, sends it to the PC as an Xbox
controller with rumble.

## How it works

The TV's kernel has `xpad`, the Linux driver for Xbox 360 and Xbox One pads over USB, but it only takes the ids in its
own table. Linux lets root add an id to a driver while it runs (`/sys/bus/usb/drivers/xpad/new_id`); the kernel
forgets it at every restart, which is why it is a Shard: Vetro starts it again after each boot.

- Only vendor-class interfaces (`ff`) are given to `xpad`; the receiver's HID interfaces (a media keyboard and a vendor
  one) stay with `usbhid`.
- If `xpad` ever takes a second vendor interface of the same device besides the pad one (`ff/5d/01`), the Shard lets it
  go, so it doesn't show up as a second pad that never moves.
- Ids that `xpad` already drives by itself (in its own table, or with a device it took without `new_id`) are left
  alone, and so are ids that something else gave it. The Shard notes the ids it gives in `/tmp` (emptied at restart).
- Switching the Shard off takes back only the ids it gave, releases those devices and has the kernel match them again,
  so a driver that takes them by itself still does.
- The Shard's page lists the controllers plugged in (id, mode, driver, input node) and lets you add the id of any other
  XInput pad the TV ignores.

Each receiver is a USB device of its own, so several can be used at once, one pad each (tried with one so far).

The commands it runs as root are listed in [`xinput-pads/README.md`](xinput-pads/README.md). It doesn't use the network.

## Install

1. Download `xinput-pads-<version>.vplugin` from [Releases](../../releases).
2. In Vetro's dashboard: **Vetro Shards → Install from a file** (needs Developer mode), choose the file, switch it on.
3. Turn the controller on in XInput mode. Its row in the Shard's page shows the driver `xpad` and an input node.

## Tested on

Samsung TU55CU7105KXXC (Crystal UHD CU7105, 55", 2023), Tizen 9.0 (firmware T-KSU2ECDEUC-0090, kernel 5.4.77, armv7l), Vetro 0.7.5, GameSir T4 Lite receiver:

- in XInput mode `xpad` takes interface 0 (`ff/5d/01`) as "Generic X-Box pad" with force feedback; interfaces 1 and 2
  (HID) stay with `usbhid`; no extra pads;
- the node is `0666`, and Vibelight 1.1.0 reads it directly: triggers on Z/RZ, rumble on, controller 1 on the PC as an
  Xbox pad.

These results come from version 0.1.1's `tv.sh` run by hand as root over SSH; the Shard itself was checked with
`vetro-plugin.cjs check` and the tests below, and has not been installed through Vetro's dashboard yet. Version 0.1.2
(take back only the ids it gave, leave alone the ids `xpad` drives by itself) is tested only against a fake `/sys`.

## Build and test

```
node test/smoke.js                                          # the Shard's lifecycle against a fake Vetro
node --test test/tv.test.cjs                                # tv.sh against a fake /sys (Linux or WSL: needs sh)
node <vetro>/app/scripts/vetro-plugin.cjs check xinput-pads
node <vetro>/app/scripts/vetro-plugin.cjs pack xinput-pads  # xinput-pads-<version>.vplugin
```

Plain ES5 in the Shard files: older TVs run Node 4.4.

## License

MIT
