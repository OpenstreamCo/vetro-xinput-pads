'use strict';
// tv.sh of the xinput-pads Shard, run against a fake /sys (VETRO_XPAD_ROOT points tv.sh at it) and fake `modprobe`,
// `insmod` and `sleep`. The files of the fake xpad driver are plain files, so a write replaces them: the tests check what
// tv.sh writes, not what the kernel would do with it. The GameSir case (interface 0 ff/5d/01, interfaces 1 and 2 HID) is
// the one seen on a real TV (Tizen 9.0, kernel 5.4.77); a stray second vendor interface and a TV without xpad were not.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');

const TVSH = [path.join(__dirname, '..', 'plugins', 'xinput-pads', 'tv.sh'), path.join(__dirname, '..', 'xinput-pads', 'tv.sh')]
  .find(f => fs.existsSync(f));

function w(file, text) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); }

// A fake TV. o.modprobeLoads: modprobe "loads" xpad (makes its folder); otherwise modprobe and insmod fail.
function fakeTv(o = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'xinput-pads-')));
  const root = path.join(dir, 'root'), bin = path.join(dir, 'bin'), calls = path.join(dir, 'calls');
  const X = path.join(root, 'sys/bus/usb/drivers/xpad');
  fs.mkdirSync(path.join(root, 'sys/bus/usb/devices'), { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  w(calls, '');
  const fakes = {
    modprobe: o.modprobeLoads ? `mkdir -p "${X}" && : > "${X}/new_id" && : > "${X}/remove_id" && : > "${X}/unbind"\n` : 'exit 1\n',
    insmod: 'exit 1\n',
    sleep: ''
  };
  for (const [name, body] of Object.entries(fakes)) {
    w(path.join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${calls}"\n${body}`);
    fs.chmodSync(path.join(bin, name), 0o755);
  }
  return {
    root, X,
    calls: () => fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean),
    xpad(ids) { for (const f of ['remove_id', 'unbind']) w(path.join(X, f), ''); w(path.join(X, 'new_id'), ids || ''); },
    file: name => fs.readFileSync(path.join(X, name), 'utf8'),
    // A USB device. interfaces: [class, subclass, protocol, driver or null, event node or null, input name]
    usb(bus, vid, pid, product, interfaces) {
      const d = path.join(root, 'sys/devices/usb3', bus);
      w(path.join(d, 'idVendor'), vid + '\n'); w(path.join(d, 'idProduct'), pid + '\n'); w(path.join(d, 'product'), product + '\n');
      fs.symlinkSync(d, path.join(root, 'sys/bus/usb/devices', bus));
      interfaces.forEach(([cls, sub, proto, driver, event, name], i) => {
        const n = `${bus}:1.${i}`, f = path.join(d, n);
        w(path.join(f, 'bInterfaceClass'), cls + '\n'); w(path.join(f, 'bInterfaceSubClass'), sub + '\n'); w(path.join(f, 'bInterfaceProtocol'), proto + '\n');
        fs.symlinkSync(f, path.join(root, 'sys/bus/usb/devices', n));
        if (driver) {
          const drv = path.join(root, 'sys/bus/usb/drivers', driver);
          fs.mkdirSync(drv, { recursive: true });
          fs.symlinkSync(drv, path.join(f, 'driver'));
          if (driver === 'xpad') fs.symlinkSync(f, path.join(drv, n));
        }
        if (event) {
          // xpad puts the input device under the interface; usbhid one level down, under the HID device.
          const input = driver === 'xpad' ? path.join(f, 'input', 'input7') : path.join(f, `0003:${vid}:${pid}.0001`, 'input', 'input8');
          fs.mkdirSync(path.join(input, event), { recursive: true });
          w(path.join(input, 'name'), (name || 'pad') + '\n');
        }
      });
    },
    run(mode, ...ids) {
      const r = cp.spawnSync('sh', [TVSH, mode, ...ids], {
        env: Object.assign({}, process.env, { VETRO_XPAD_ROOT: root, PATH: bin + ':' + process.env.PATH }), encoding: 'utf8', timeout: 10000
      });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim().split('\n').map(l => l.split('\t'));
    }
  };
}

const did = out => out.filter(f => f[0] === 'did').map(f => f[1]);
const ifaces = out => out.filter(f => f[0] === 'iface');

// As seen on the TV: the receiver with its pad in XInput mode, before xpad knows the id.
function gamesir(tv, padDriver) {
  tv.usb('3-1.1', '3537', '1040', 'XBOX 360 For Windows', [
    ['ff', '5d', '01', padDriver || null, padDriver ? 'event17' : null, 'Generic X-Box pad'],
    ['03', '01', '01', 'usbhid', 'event18', '2.4G XBOX 360 For Windows Keyboard'],
    ['03', '00', '00', 'usbhid', null]
  ]);
}

test('apply gives xpad the GameSir id once, for vendor-class interfaces only', () => {
  const tv = fakeTv();
  tv.xpad('');
  gamesir(tv);
  const out = tv.run('apply', '3537:1040');
  assert.equal(tv.file('new_id'), '3537 1040 ff\n');
  assert.deepEqual(did(out), ['gave xpad 3537:1040']);
  assert.deepEqual(out.find(f => f[0] === 'xpad'), ['xpad', 'loaded']);
  assert.deepEqual(out.find(f => f[0] === 'id'), ['id', '3537:1040', 'registered']);
  assert.deepEqual(ifaces(out).map(f => [f[1], f[3], f[4]]), [['3-1.1:1.0', 'ff/5d/01', '-'], ['3-1.1:1.1', '03/01/01', 'usbhid'], ['3-1.1:1.2', '03/00/00', 'usbhid']]);
  assert.equal(tv.file('unbind'), '');

  // Applied again (every 30 s): new_id already lists it, so it is not written a second time.
  tv.xpad('3537 1040 ff\n# untouched\n');
  assert.deepEqual(did(tv.run('apply', '3537:1040')), []);
  assert.equal(tv.file('new_id'), '3537 1040 ff\n# untouched\n');
});

test('check shows the pad bound to xpad with its input node, and writes nothing', () => {
  const tv = fakeTv();
  tv.xpad('3537 1040 ff\n');
  gamesir(tv, 'xpad');
  const out = tv.run('check', '3537:1040');
  assert.deepEqual(ifaces(out)[0], ['iface', '3-1.1:1.0', '3537:1040', 'ff/5d/01', 'xpad', 'event17', 'XBOX 360 For Windows', 'Generic X-Box pad']);
  assert.deepEqual(ifaces(out)[1].slice(4), ['usbhid', 'event18', 'XBOX 360 For Windows', '2.4G XBOX 360 For Windows Keyboard']);
  assert.deepEqual(did(out), []);
  assert.equal(tv.file('new_id'), '3537 1040 ff\n');
  assert.equal(tv.file('unbind'), '');
});

test('a second vendor interface bound next to the pad one is let go; the pad stays', () => {
  const tv = fakeTv();
  tv.xpad('3537 1040 ff\n');
  tv.usb('3-1.1', '3537', '1040', 'XBOX 360 For Windows', [['ff', '5d', '01', 'xpad', 'event17'], ['ff', '5d', '03', 'xpad', 'event19']]);
  const out = tv.run('apply', '3537:1040');
  assert.equal(tv.file('unbind'), '3-1.1:1.1\n');
  assert.deepEqual(did(out), ['let go of 3-1.1:1.1, not the pad interface']);
});

test('a vendor interface alone is kept, even if it is not the Xbox 360 one', () => {
  const tv = fakeTv();
  tv.xpad('3537 1040 ff\n');
  tv.usb('3-1.1', '3537', '1040', 'Some pad', [['ff', '47', 'd0', 'xpad', 'event17']]);
  tv.run('apply', '3537:1040');
  assert.equal(tv.file('unbind'), '');
});

test('remove takes the id back and releases the device; other pads on xpad are left alone', () => {
  const tv = fakeTv();
  tv.xpad('3537 1040 ff\n');
  gamesir(tv, 'xpad');
  tv.usb('3-1.2', '045e', '028e', 'Controller', [['ff', '5d', '01', 'xpad', 'event20']]);   // an Xbox 360 pad xpad knows by itself
  const out = tv.run('remove', '3537:1040');
  assert.equal(tv.file('remove_id'), '3537 1040\n');
  assert.equal(tv.file('unbind'), '3-1.1:1.0\n');
  assert.deepEqual(did(out), ['took 3537:1040 back from xpad', 'released 3-1.1:1.0']);

  tv.xpad('3537 1040 ff\n');
  tv.run('apply', '3537:1040');
  assert.equal(tv.file('unbind'), '', 'apply does not touch the 045e pad');
});

test('no xpad: apply loads the module, or says the TV has none', () => {
  const loads = fakeTv({ modprobeLoads: true });
  const out = loads.run('apply', '3537:1040');
  assert.ok(loads.calls().includes('modprobe xpad'));
  assert.deepEqual(did(out), ['loaded the xpad module', 'gave xpad 3537:1040']);
  assert.equal(loads.file('new_id'), '3537 1040 ff\n');

  const none = fakeTv();
  const out2 = none.run('apply', '3537:1040');
  assert.deepEqual(out2.find(f => f[0] === 'xpad'), ['xpad', 'missing']);
  assert.deepEqual(did(out2), ['no xpad driver on this TV']);
  assert.deepEqual(none.calls().filter(c => !c.startsWith('sleep')).map(c => c.split(' ')[0]), ['modprobe', 'insmod']);
});

test('ids that are not vvvv:pppp are ignored and never written', () => {
  const tv = fakeTv();
  tv.xpad('');
  const out = tv.run('apply', '3537:1040;reboot', '../../x', '3537:10400', '2DC8:3106');
  assert.equal(did(out).filter(d => d.startsWith('ignored a bad id')).length, 3);
  assert.equal(tv.file('new_id'), '2dc8 3106 ff\n', 'upper-case hex is accepted and written lower-case');
});
