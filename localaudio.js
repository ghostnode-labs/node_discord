'use strict';
/*
 * GhostNode-Bot – ein gemeinsamer HTTP-Server nur auf 127.0.0.1, von dem der eigene Lavalink Ton abholt:
 * /v/… Ansagen des Vorlesers (vorlesen.js), /r/… Weiterreichung freier Radio-Links (relay.js). Zufälliger Port, nie öffentlich.
 */
const http = require('http');

const LOCAL = ['127.0.0.1', '::ffff:127.0.0.1'];

function create() {
    const routes = new Map();
    let server = null, ready = null;
    function handle(req, res) {
        if (!LOCAL.includes(req.socket.remoteAddress)) return req.socket.destroy();
        for (const [prefix, fn] of routes) if (String(req.url).startsWith(prefix)) return fn(req, res);
        res.writeHead(404); res.end();
    }
    return {
        route(prefix, fn) { routes.set(prefix, fn); },
        listen() {
            if (!ready) {
                ready = new Promise((ok, bad) => {
                    server = http.createServer(handle);
                    server.on('error', e => { ready = null; bad(e); });
                    server.listen(0, '127.0.0.1', () => { server.unref(); ok(server.address().port); });
                });
            }
            return ready;
        },
        close() { if (server) { server.close(); server.closeAllConnections(); } server = null; ready = null; },
        handle,
    };
}

module.exports = { create };
