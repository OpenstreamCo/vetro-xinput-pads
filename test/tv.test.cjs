'use strict';
// tv.sh of the xinput-pads Shard, run against a fake root (VETRO_XPAD_ROOT points tv.sh at it) and fake `modprobe`,
// `insmod`, `sleep` and `uname`. The files of the fake xpad driver are plain files, so a write replaces them: the tests
// check what tv.sh writes, not what the kernel would do with it. The GameSir case (interface 0 ff/5d/01, interfaces 1
// and 2 HID) is the one seen on a real TV (Tizen 9.0, kernel 5.4.77); the other devices were not.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');

const TVSH = [path.join(__dirname, '..', 'plugins', 'xinput-pads', 'tv.sh'), path.join(__dirname, '..', 'xinput-pads', 'tv.sh')]
  .find(f => fs.existsSync(f));
const KERNEL = '5.4.77-test';

function w(file, text) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); }

// A fake TV. o.modprobeLoads: modprobe "loads" xpad (makes its folder); otherwise modprobe and insmod fail.
// o.noTmp: the TV has no writable /tmp, so the Shard can't note what it gives.
function fakeTv(o = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'xinput-pads-')));
  const root = path.join(dir, 'root'), bin = path.join(dir, 'bin'), calls = path.join(dir, 'calls');
  const X = path.join(root, 'sys/bus/usb/drivers/xpad');
  const ADDED = path.join(root, 'tmp/vetro-xinput-pads.added');
  const PROBE = path.join(root, 'sys/bus/usb/drivers_probe');
  fs.mkdirSync(path.join(root, 'sys/bus/usb/devices'), { recursive: true });
  if (!o.noTmp) fs.mkdirSync(path.join(root, 'tmp'), { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  w(calls, '');
  w(PROBE, '');
  const fakes = {
    modprobe: o.modprobeLoads ? `mkdir -p "${X}" && : > "${X}/new_id" && : > "${X}/remove_id" && : > "${X}/unbind"\n` : 'exit 1\n',
    insmod: 'exit 1\n',
    sleep: '',
    uname: `echo ${KERNEL}\n`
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
    probe: () => fs.readFileSync(PROBE, 'utf8'),
    // The ids the Shard noted as given by itself.
    noted(text) { if (text !== undefined) w(ADDED, text); return fs.existsSync(ADDED) ? fs.readFileSync(ADDED, 'utf8') : null; },
    // xpad's own table, as the kernel's modules.alias lists it.
    aliases(lines) { w(path.join(root, 'lib/modules', KERNEL, 'modules.alias'), lines.join('\n') + '\n'); },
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
const idState = (out, id) => (out.find(f => f[0] === 'id' && f[1] === id) || [])[2];

// As seen on the TV: the receiver with its pad in XInput mode, before xpad knows the id.
function gamesir(tv, padDriver) {
  tv.usb('3-1.1', '3537', '1040', 'XBOX 360 For Windows', [
    ['ff', '5d', '01', padDriver || null, padDriver ? 'event17' : null, 'Generic X-Box pad'],
    ['03', '01', '01', 'usbhid', 'event18', '2.4G XBOX 360 For Windows Keyboard'],
    ['03', '00', '00', 'usbhid', null]
  ]);
}

// An original Xbox 360 pad: xpad drives it by itself, without new_id.
function xbox360(tv) {
  tv.usb('3-1.2', '045e', '028e', 'Controller', [['ff', '5d', '01', 'xpad', 'event20'], ['ff', '5d', '03', 'xpad', 'event21']]);
}

test('apply gives xpad the GameSir id once, for vendor-class interfaces only, and notes it', () => {
  const tv = fakeTv();
  tv.xpad('');
  gamesir(tv);
  const out = tv.run('apply', '3537:1040');
  assert.equal(tv.file('new_id'), '3537 1040 ff\n');
  assert.equal(tv.noted(), '3537:1040\n');
  assert.deepEqual(did(out), ['gave xpad 3537:1040']);
  assert.deepEqual(out.find(f => f[0] === 'xpad'), ['xpad', 'loaded']);
  assert.equal(idState(out, '3537:1040'), 'added');
  assert.deepEqual(ifaces(out).map(f => [f[1], f[3], f[4]]), [['3-1.1:1.0', 'ff/5d/01', '-'], ['3-1.1:1.1', '03/01/01', 'usbhid'], ['3-1.1:1.2', '03/00/00', 'usbhid']]);
  assert.equal(tv.file('unbind'), '');
  assert.ok(tv.calls().includes('sleep 1'));

  // Applied again (every 30 s): new_id already lists it, so it is not written or noted a second time.
  tv.xpad('3537 1040 ff\n# untouched\n');
  assert.deepEqual(did(tv.run('apply', '3537:1040')), []);
  assert.equal(tv.file('new_id'), '3537 1040 ff\n# untouched\n');
  assert.equal(tv.noted(), '3537:1040\n');
});

test('check shows the pad bound to xpad with its input node, and writes nothing', () => {
  const tv = fakeTv();
  tv.xpad('3537 1040 ff\n');
  tv.noted('3537:1040\n');
  gamesir(tv, 'xpad');
  const out = tv.run('check', '3537:1040');
  assert.equal(idState(out, '3537:1040'), 'added');
  assert.deepEqual(ifaces(out)[0], ['iface', '3-1.1:1.0', '3537:1040', 'ff/5d/01', 'xpad', 'event17', 'XBOX 360 For Windows', 'Generic X-Box pad']);
  assert.deepEqual(ifaces(out)[1].slice(4), ['usbhid', 'event18', 'XBOX 360 For Windows', '2.4G XBOX 360 For Windows Keyboard']);
  assert.deepEqual(did(out), []);
  assert.equal(tv.file('new_id'), '3537 1040 ff\n');
  assert.equal(tv.file('unbind'), '');
  assert.equal(tv.noted(), '3537:1040\n');
});

test('a second vendor interface bound next to the pad one is let go; the pad stays', () => {
  const tv = fakeTv();
  tv.xpad('3537 1040 ff\n');
  tv.noted('3537:1040\n');
  tv.usb('3-1.1', '3537', '1040', 'XBOX 360 For Windows', [['ff', '5d', '01', 'xpad', 'event17'], ['ff', '5d', '03', 'xpad', 'event19']]);
  const out = tv.run('apply', '3537:1040');
  assert.equal(tv.file('unbind'), '3-1.1:1.1\n');
  assert.deepEqual(did(out), ['let go of 3-1.1:1.1, not the pad interface']);
});

test('a vendor interface alone is kept, even if it is not the Xbox 360 one', () => {
  const tv = fakeTv();
  tv.xpad('3537 1040 ff\n');
  tv.noted('3537:1040\n');
  tv.usb('3-1.1', '3537', '1040', 'Some pad', [['ff', '47', 'd0', 'xpad', 'event17']]);
  tv.run('apply', '3537:1040');
  assert.equal(tv.file('unbind'), '');
});

test('an id xpad already drives (a plugged-in Xbox 360 pad) is never given, let go or released', () => {
  const tv = fakeTv();
  tv.xpad('');
  xbox360(tv);
  let out = tv.run('apply', '045e:028e');
  assert.equal(tv.file('new_id'), '', 'not given');
  assert.equal(tv.noted(), null, 'not noted');
  assert.equal(tv.file('unbind'), '', 'its headset interface is not let go');
  assert.equal(idState(out, '045e:028e'), 'builtin');
  assert.deepEqual(did(out), []);

  // Switching the Shard off, or removing the id from the list: the pad keeps working.
  out = tv.run('remove', '045e:028e');
  assert.equal(tv.file('remove_id'), '');
  assert.equal(tv.file('unbind'), '');
  assert.equal(tv.probe(), '');
  assert.deepEqual(did(out), []);
});

test("an id in xpad's own table is left alone even with no device plugged in", () => {
  const tv = fakeTv();
  tv.xpad('');
  tv.aliases([
    'alias usb:v045Ep028Ed*dc*dsc*dp*ic*isc*ip*in* xpad',
    'alias usb:v24C6p*d*dc*dsc*dp*icFFisc5Dip01in* xpad',
    'alias usb:v3537p1041d*dc*dsc*dp*ic*isc*ip*in* usbhid'
  ]);
  const out = tv.run('apply', '045e:028e', '24c6:5300', '3537:1041');
  assert.equal(idState(out, '045e:028e'), 'builtin');
  assert.equal(idState(out, '24c6:5300'), 'builtin', 'the whole maker is in the table');
  assert.equal(idState(out, '3537:1041'), 'added', 'an alias of another driver does not count');
  assert.equal(tv.file('new_id'), '3537 1041 ff\n');
  assert.equal(tv.noted(), '3537:1041\n');
});

test('remove takes back an id it gave, releases the device and has the kernel match it again', () => {
  const tv = fakeTv();
  tv.xpad('3537 1040 ff\n');
  tv.noted('3537:1040\n');
  gamesir(tv, 'xpad');
  xbox360(tv);
  const out = tv.run('remove', '3537:1040');
  assert.equal(tv.file('remove_id'), '3537 1040\n');
  assert.equal(tv.file('unbind'), '3-1.1:1.0\n', 'only the GameSir pad, not the Xbox 360 pad');
  assert.equal(tv.probe(), '3-1.1:1.0\n');
  assert.deepEqual(did(out).map(d => d.replace(/, now with .*/, '')), ['took 3537:1040 back from xpad', 'released 3-1.1:1.0']);
  // The fake new_id is a plain file, so it still lists the id: the note is kept, to take it back next time.
  assert.equal(tv.noted(), '3537:1040\n');

  // Once new_id no longer lists it (a real kernel drops it at the first remove_id), the note goes too.
  tv.xpad('');
  tv.run('remove', '3537:1040');
  assert.equal(tv.noted(), '');
});

test('remove leaves alone an id that something else gave xpad', () => {
  const tv = fakeTv();
  tv.xpad('3537 1040 ff\n');
  gamesir(tv, 'xpad');
  let out = tv.run('check', '3537:1040');
  assert.equal(idState(out, '3537:1040'), 'other');
  out = tv.run('remove', '3537:1040');
  assert.equal(tv.file('remove_id'), '');
  assert.equal(tv.file('unbind'), '');
  assert.deepEqual(did(out), ['left 3537:1040 alone: this Shard did not give it to xpad']);
  // apply doesn't adopt it either, nor let go of its interfaces.
  out = tv.run('apply', '3537:1040');
  assert.equal(tv.file('new_id'), '3537 1040 ff\n');
  assert.equal(tv.noted(), null);
});

test('an id the Shard cannot note is not given', () => {
  const tv = fakeTv({ noTmp: true });
  tv.xpad('');
  gamesir(tv);
  const out = tv.run('apply', '3537:1040');
  assert.equal(tv.file('new_id'), '');
  assert.equal(idState(out, '3537:1040'), 'absent');
  assert.equal(did(out).length, 1);
  assert.match(did(out)[0], /^could not write .*vetro-xinput-pads\.added, so 3537:1040 was not given$/);
});

test('no xpad: apply loads the module, or says the TV has none; with no ids it loads nothing', () => {
  const loads = fakeTv({ modprobeLoads: true });
  const out = loads.run('apply', '3537:1040');
  assert.ok(loads.calls().includes('modprobe xpad'));
  assert.deepEqual(did(out), ['loaded the xpad module', 'gave xpad 3537:1040']);
  assert.equal(loads.file('new_id'), '3537 1040 ff\n');

  const none = fakeTv();
  const out2 = none.run('apply', '3537:1040');
  assert.deepEqual(out2.find(f => f[0] === 'xpad'), ['xpad', 'missing']);
  assert.deepEqual(did(out2), ['no xpad driver on this TV']);
  assert.deepEqual(none.calls().map(c => c.split(' ')[0]).filter(c => c === 'modprobe' || c === 'insmod'), ['modprobe', 'insmod']);

  const empty = fakeTv({ modprobeLoads: true });
  const out3 = empty.run('apply');
  assert.deepEqual(empty.calls().filter(c => !c.startsWith('uname')), [], 'no modprobe, no sleep');
  assert.deepEqual(out3, [['xpad', 'missing']]);
});

test('ids that are not vvvv:pppp are ignored and never written', () => {
  const tv = fakeTv();
  tv.xpad('');
  const out = tv.run('apply', '3537:1040;reboot', '../../x', '3537:10400', '2DC8:3106');
  assert.equal(did(out).filter(d => d.startsWith('ignored a bad id')).length, 3);
  assert.equal(tv.file('new_id'), '2dc8 3106 ff\n', 'upper-case hex is accepted and written lower-case');
  assert.equal(tv.noted(), '2dc8:3106\n');
});
