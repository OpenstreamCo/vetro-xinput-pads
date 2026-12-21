'use strict';
// XInput pads: gives the TV's xpad driver the controllers in XInput mode that it doesn't know by their USB id, such as
// the GameSir receivers (3537:1040), so they work as Xbox 360 pads: analog triggers, D-pad, Guide and rumble.
// The kernel forgets the ids at every TV restart, which is why the Shard gives them again after every boot.
// Switching the Shard off takes them back. The commands are in tv.sh. Plain ES5: older TVs run Node 4.4.

var fs = require('fs');
var path = require('path');

var VERSION = '0.1.2';
var DEFAULT_IDS = ['3537:1040'];   // GameSir receiver in XInput mode
var MAX_IDS = 16;
var ID_RE = /^[0-9a-f]{4}:[0-9a-f]{4}$/;

module.exports = function (ctx) {
    var FIRST_MS = 3000;
    var POLL_MS = 30000;      // xpad reloaded, or a pad plugged in with a stray interface
    var RUN_MS = 10000;

    var timer = null, stopped = true, busy = false;
    var last = { xpad: null, ids: [], ifaces: [], did: [], at: null, error: null };

    function ids() {
        var c = (ctx.config && ctx.config.get && ctx.config.get()) || {};
        var list = Array.isArray(c.ids) ? c.ids : DEFAULT_IDS;
        return list.filter(function (x) { return typeof x === 'string' && ID_RE.test(x); }).slice(0, MAX_IDS);
    }

    function script() { return fs.readFileSync(path.join(ctx.dir, 'tv.sh'), 'utf8'); }
    function b64(text) {
        var hasFrom = typeof Buffer.from === 'function' && Buffer.from !== Uint8Array.from;   // Node 4.4 has only the TypedArray one
        return (hasFrom ? Buffer.from(text, 'utf8') : new Buffer(text, 'utf8')).toString('base64');
    }
    // The ids are checked against ID_RE before they get here: only hex digits and a colon reach the shell.
    function command(mode, list) {
        return 'sh -c "$(echo ' + b64(script()) + ' | base64 -d)" vetro-xinput-pads ' + mode + (list.length ? ' ' + list.join(' ') : '');
    }

    function parse(text) {
        var o = { xpad: null, ids: [], ifaces: [], did: [] };
        String(text || '').split('\n').forEach(function (line) {
            var f = line.replace(/\r$/, '').split('\t');
            if (f[0] === 'xpad') o.xpad = f[1] === 'loaded';
            // added: given by this Shard; builtin: xpad drives it by itself; other: given by someone else; absent.
            else if (f[0] === 'id' && f.length >= 3) o.ids.push({ id: f[1], state: f[2], registered: f[2] === 'added' || f[2] === 'other' });
            else if (f[0] === 'iface' && f.length >= 8) {
                o.ifaces.push({ name: f[1], id: f[2], kind: f[3], driver: f[4] === '-' ? null : f[4],
                    event: f[5] === '-' ? null : f[5], product: f[6] === '-' ? null : f[6], input: f[7] === '-' ? null : f[7] });
            } else if (f[0] === 'did' && f[1]) o.did.push(f[1]);
        });
        return o;
    }

    // One tv.sh at a time: two applies at once could both find an id missing and give it to xpad twice.
    var chain = Promise.resolve();
    function runOn(mode, list) {
        var p = chain.then(function () { return ctx.execute(command(mode, list), RUN_MS); }).then(function (r) {
            var o = parse(r && r.stdout);
            if (o.xpad === null) throw new Error('No answer from the TV' + (r && r.stderr ? ': ' + String(r.stderr).slice(0, 160) : ''));
            last.xpad = o.xpad; last.ids = o.ids; last.ifaces = o.ifaces; last.at = Date.now(); last.error = null;
            if (o.did.length) last.did = o.did.concat(last.did).slice(0, 12);
            return last;
        }, function (e) {
            last.error = String(e && e.message || e).slice(0, 200);
            throw e;
        });
        chain = p.catch(function () {});
        return p;
    }

    function later(ms) {
        if (stopped) return;
        clearTimeout(timer);
        timer = setTimeout(tick, ms);
    }

    function tick() {
        if (stopped || busy) return;
        busy = true;
        runOn('apply', ids()).catch(function () { /* in last.error */ }).then(function () {
            busy = false;
            later(POLL_MS);
        });
    }

    var page = null;
    function uiPage() {
        if (page) return page;
        var places = [path.join(__dirname, 'ui.html'), path.join(ctx.dir || '', 'ui.html')];
        for (var i = 0; i < places.length; i++) {
            try { page = fs.readFileSync(places[i], 'utf8'); return page; } catch (e) { /* next */ }
        }
        return '<!doctype html><meta charset="utf-8"><p>ui.html is missing from the Shard folder: reinstall this Shard.</p>';
    }

    function json(res, body, code) {
        res.writeHead(code || 200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify(body));
    }

    function readBody(req, cb) {
        var chunks = [], size = 0, done = false;
        req.on('data', function (c) {
            size += c.length;
            if (size > 4096) { if (!done) { done = true; cb(new Error('Too large')); } return; }
            chunks.push(c);
        });
        req.on('end', function () {
            if (done) return;
            done = true;
            try { cb(null, JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { cb(new Error('Not JSON')); }
        });
        req.on('error', function (e) { if (!done) { done = true; cb(e); } });
    }

    function view() {
        return { version: VERSION, running: !stopped, configured: ids(), xpad: last.xpad, ids: last.ids, ifaces: last.ifaces,
            did: last.did, at: last.at, error: last.error };
    }

    // New list from the page: ids that left it are taken back from xpad, the rest is applied at once.
    function setIds(list, res) {
        if (!Array.isArray(list)) { json(res, { error: 'ids must be a list' }, 400); return; }
        var clean = [];
        for (var i = 0; i < list.length; i++) {
            var x = String(list[i]).trim().toLowerCase();
            if (!ID_RE.test(x)) { json(res, { error: 'Not a USB id (vvvv:pppp): ' + String(list[i]).slice(0, 20) }, 400); return; }
            if (clean.indexOf(x) < 0) clean.push(x);
        }
        if (clean.length > MAX_IDS) { json(res, { error: 'At most ' + MAX_IDS + ' ids' }, 400); return; }
        var gone = ids().filter(function (x) { return clean.indexOf(x) < 0; });
        ctx.config.set({ ids: clean });
        var p = gone.length ? runOn('remove', gone).catch(function () {}) : Promise.resolve();
        p.then(function () { return stopped ? runOn('check', clean) : runOn('apply', clean); })
            .then(function () { json(res, view()); }, function (e) { json(res, { error: String(e && e.message || e) }, 503); });
    }

    return {
        start: function () { stopped = false; later(FIRST_MS); },
        stop: function () {
            stopped = true;
            clearTimeout(timer);
            timer = null;
            // Gives the TV back as it was: the ids this Shard gave are taken back, and pads with them have no driver
            // again. Ids xpad drives by itself, or that something else gave it, are not touched (tv.sh).
            runOn('remove', ids()).catch(function () {});
        },
        status: function () {
            var pads = last.ifaces.filter(function (f) { return f.driver === 'xpad' && f.event; }).length;
            return { xpad: last.xpad, pads: pads, error: last.error };
        },
        route: function (req, res, sub) {
            if (sub === 'ui' && req.method === 'GET') {
                res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
                res.end(uiPage());
                return true;
            }
            if (sub === 'state' && req.method === 'GET') {
                runOn('check', ids()).then(function () { json(res, view()); }, function () { json(res, view()); });
                return true;
            }
            if (sub === 'ids' && req.method === 'POST') {
                readBody(req, function (err, body) {
                    if (err) { json(res, { error: err.message }, 400); return; }
                    setIds(body && body.ids, res);
                });
                return true;
            }
            return false;
        }
    };
};
module.exports.VERSION = VERSION;
