'use strict';
// Lifecycle test of the Shard with a fake Vetro: start, the state route, editing the ids, a bad id, the page, stop.
// The TV's answers are made up, so this checks the Shard's own logic, not the TV. Run: node test/smoke.js
var assert = require('assert');
var path = require('path');
var EventEmitter = require('events');

var dir = path.join(__dirname, '..', 'xinput-pads');
var calls = [], saved = null;
var ctx = {
    id: 'xinput-pads', dir: dir,
    config: { get: function () { return saved; }, set: function (o) { saved = o; } },
    execute: function (cmd) {
        var args = cmd.split('vetro-xinput-pads ')[1];
        calls.push(args);
        var mode = args.split(' ')[0], ids = args.split(' ').slice(1);
        var out = 'xpad\tloaded\n' + ids.map(function (i) { return 'id\t' + i + '\t' + (mode === 'apply' ? 'registered' : 'absent'); }).join('\n') +
            '\niface\t3-1.1:1.0\t3537:1040\tff/5d/01\txpad\tevent17\tXBOX 360 For Windows\tGeneric X-Box pad\n' +
            (mode === 'apply' ? 'did\tgave xpad 3537:1040\n' : '');
        return new Promise(function (resolve) { setTimeout(function () { resolve({ stdout: out, stderr: '' }); }, 10); });
    }
};

var shard = require(path.join(dir, 'index.js'))(ctx);

function res(done) {
    return { code: 0, writeHead: function (c) { this.code = c; }, end: function (b) { done(this.code, b); } };
}
function get(sub, done) { assert.ok(shard.route({ method: 'GET' }, res(done), sub), 'route ' + sub); }
function post(sub, body, done) {
    var req = new EventEmitter();
    req.method = 'POST';
    assert.ok(shard.route(req, res(done), sub), 'route ' + sub);
    req.emit('data', new Buffer(JSON.stringify(body)));
    req.emit('end');
}

shard.start();
setTimeout(function () {
    assert.deepEqual(calls, ['apply 3537:1040'], 'start applies the default id');
    assert.deepEqual(shard.status(), { xpad: true, pads: 1, error: null });
    get('state', function (code, body) {
        var s = JSON.parse(body);
        assert.equal(code, 200);
        assert.deepEqual(s.configured, ['3537:1040']);
        assert.equal(s.ifaces.length, 1);
        assert.equal(s.ifaces[0].driver, 'xpad');
        post('ids', { ids: ['3537:1040', '2DC8:3106'] }, function (c2, b2) {
            assert.equal(c2, 200);
            assert.deepEqual(JSON.parse(b2).configured, ['3537:1040', '2dc8:3106'], 'ids are lower-cased');
            assert.equal(calls[calls.length - 1], 'apply 3537:1040 2dc8:3106');
            post('ids', { ids: ['2dc8:3106'] }, function (c3) {
                assert.equal(c3, 200);
                assert.deepEqual(calls.slice(-2), ['remove 3537:1040', 'apply 2dc8:3106'], 'an id taken off the list is taken back from xpad');
                post('ids', { ids: ['3537;reboot'] }, function (c4) {
                    assert.equal(c4, 400, 'anything but vvvv:pppp is refused');
                    assert.deepEqual(saved, { ids: ['2dc8:3106'] }, 'a refused list is not saved');
                    get('ui', function (c5, b5) {
                        assert.equal(c5, 200);
                        assert.ok(b5.indexOf('XInput pads') > 0);
                        shard.stop();
                        setTimeout(function () {
                            assert.equal(calls[calls.length - 1], 'remove 2dc8:3106', 'stop takes the ids back');
                            console.log('ok: ' + calls.length + ' tv.sh runs');
                        }, 50);
                    });
                });
            });
        });
    });
}, 3300);
