'use strict';

/**
 * Run a dashboard report inside this process.
 * The minute refresher used to HTTP-fetch itself. On Cloud Run that fetch
 * can fail, and Node reports only "fetch failed".
 *
 * The fake socket must accept writes after the handler finishes. Destroying
 * it while Express is still flushing headers produces write EPIPE and aborts
 * the refresh.
 */

const http = require('http');
const { Socket } = require('net');

function invokeReport(app, { path, query, headers = {} }) {
  return new Promise((resolve, reject) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query || {})) {
      if (value == null) continue;
      params.set(key, String(value));
    }
    const url = params.toString() ? `${path}?${params}` : path;
    const socket = new Socket();
    Object.defineProperty(socket, 'remoteAddress', { configurable: true, get: () => '127.0.0.1' });
    socket.on('error', () => {});
    socket.write = (_chunk, encoding, cb) => {
      if (typeof encoding === 'function') encoding();
      else if (typeof cb === 'function') cb();
      return true;
    };
    socket.end = (_chunk, encoding, cb) => {
      if (typeof encoding === 'function') encoding();
      else if (typeof cb === 'function') cb();
      return socket;
    };
    const req = new http.IncomingMessage(socket);
    req.method = 'GET';
    req.url = url;
    req.headers = {};
    for (const [key, value] of Object.entries(headers)) req.headers[key.toLowerCase()] = String(value);
    req.headers.host = '127.0.0.1';
    req.socket = socket;
    req.connection = socket;
    const res = new http.ServerResponse(req);
    res.assignSocket(socket);
    const chunks = [];
    let settled = false;
    const push = (chunk, encoding) => {
      if (!chunk || settled) return;
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf8'));
    };
    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    res.write = (chunk, encoding, cb) => {
      push(chunk, encoding);
      if (typeof encoding === 'function') encoding();
      else if (typeof cb === 'function') cb();
      return true;
    };
    res.on('error', (err) => {
      if (!settled) done(reject, err);
    });
    res.end = (chunk, encoding, cb) => {
      push(chunk, encoding);
      if (typeof encoding === 'function') encoding();
      else if (typeof cb === 'function') cb();
      done(resolve, { status: res.statusCode || 200, body: Buffer.concat(chunks).toString('utf8') });
      return res;
    };
    try {
      app.handle(req, res, (err) => {
        if (err) done(reject, err);
      });
    } catch (err) {
      done(reject, err);
    }
  });
}

module.exports = { invokeReport };
