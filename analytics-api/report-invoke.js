'use strict';

/**
 * Run a dashboard report inside this process.
 * The minute refresher used to HTTP-fetch itself. On Cloud Run that fetch
 * can fail, and Node reports only "fetch failed".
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
    const req = new http.IncomingMessage(socket);
    req.method = 'GET';
    req.url = url;
    req.headers = {};
    for (const [key, value] of Object.entries(headers)) req.headers[key.toLowerCase()] = String(value);
    req.headers.host = '127.0.0.1';
    req.socket = { remoteAddress: '127.0.0.1' };
    const res = new http.ServerResponse(req);
    const chunks = [];
    res.write = (chunk, encoding, cb) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      if (typeof encoding === 'function') encoding();
      else if (typeof cb === 'function') cb();
      return true;
    };
    res.on('error', reject);
    const finish = (value) => {
      socket.destroy();
      resolve(value);
    };
    const fail = (err) => {
      socket.destroy();
      reject(err);
    };
    res.end = (chunk, encoding, cb) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      if (typeof encoding === 'function') encoding();
      else if (typeof cb === 'function') cb();
      finish({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') });
      return res;
    };
    try {
      app.handle(req, res);
    } catch (err) {
      fail(err);
    }
  });
}

module.exports = { invokeReport };
