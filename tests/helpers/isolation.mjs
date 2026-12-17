// Test isolation, loaded before any test module by the "test" script (tsx --import ./tests/helpers/isolation.mjs --test ...).
// A test run must never reach a real service or use a real key, even on a machine where the keys are user environment
// variables and so sit in the environment of every shell:
// 1. The key names below, and any name ending in _TOKEN, _API_KEY or _SECRET, are deleted from process.env before any test
//    module loads. Child processes inherit the cleaned environment, and NODE_OPTIONS carries this file into every Node child
//    too (spawned test servers, hook scripts).
// 2. Any fetch, http(s) request or socket connect to a host other than 127.0.0.1, ::1 or localhost throws a clear error
//    instead of going out. A connect that brings its own name lookup is allowed only when every address it returns is one of
//    those. Tests that pass their own fetch stub never reach this guard.
// Values are never printed: errors name the host only, never the URL, headers or body.
import net from 'node:net';

export const LIVE_KEY_NAMES = Object.freeze([
  'NOTION_TOKEN',
  'DASHED_REMOTE_HOST',
  'ANTHROPIC_API_KEY',
]);

export const SECRET_NAME = /_(TOKEN|API_KEY|SECRET)$/i;

for (const name of LIVE_KEY_NAMES) delete process.env[name];
for (const name of Object.keys(process.env)) if (SECRET_NAME.test(name)) delete process.env[name];
// Read by server/user-env.ts: a process under test never fills these names from the registry or an env file.
process.env.DASHED_TEST_ISOLATION = '1';

const SELF = import.meta.url;
const nodeOptions = process.env.NODE_OPTIONS ?? '';
if (!nodeOptions.includes(SELF)) process.env.NODE_OPTIONS = `${nodeOptions} --import ${SELF}`.trim();

export const BLOCKED_CODE = 'ERR_TEST_NETWORK_BLOCKED';

/** True for the only hosts a test may reach. An empty host is the local default. */
export function isLoopbackHost(host) {
  if (host === undefined || host === null || host === '') return true;
  const h = String(host).trim().toLowerCase().replace(/^\[(.*)\]$/, '$1').replace(/\.$/, '');
  return h === '127.0.0.1' || h === '::1' || h === 'localhost';
}

function blocked(host, via) {
  const err = new Error(
    `Test isolation refused a ${via} to "${String(host)}". Tests may only reach 127.0.0.1, ::1 or localhost; pass a fetch stub or start a local server instead.`,
  );
  err.code = BLOCKED_CODE;
  return err;
}

const GUARD = Symbol.for('dashed.testIsolation');

if (!globalThis.fetch?.[GUARD]) {
  const realFetch = globalThis.fetch;
  const guardedFetch = function fetch(input, init) {
    let url;
    try {
      url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url);
    } catch {
      return realFetch.call(this, input, init); // not an absolute URL: fetch rejects it itself, nothing goes out
    }
    if (url.protocol !== 'data:' && url.protocol !== 'blob:' && !isLoopbackHost(url.hostname)) {
      return Promise.reject(blocked(url.hostname, 'fetch'));
    }
    return realFetch.call(this, input, init);
  };
  guardedFetch[GUARD] = true;
  globalThis.fetch = guardedFetch;
}

if (!net.Socket.prototype.connect[GUARD]) {
  const realConnect = net.Socket.prototype.connect;
  const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1']);
  const guardedConnect = function connect(...args) {
    let opts = args[0];
    if (Array.isArray(opts)) opts = opts[0]; // net passes [options, callback] internally
    let host;
    let lookup;
    if (opts !== null && typeof opts === 'object') {
      if (opts.path) return realConnect.apply(this, args); // a local pipe or socket file
      host = opts.host;
      lookup = opts.lookup;
    } else if (typeof opts === 'number' || /^\d+$/.test(String(opts))) {
      host = typeof args[1] === 'string' ? args[1] : undefined;
    } else {
      return realConnect.apply(this, args); // connect(path): a local pipe or socket file
    }
    // An address literal is never looked up, so it is judged as it is.
    if (net.isIP(String(host ?? '').replace(/^\[(.*)\]$/, '$1'))) {
      if (isLoopbackHost(host)) return realConnect.apply(this, args);
      throw blocked(host, 'connection');
    }
    if (typeof lookup !== 'function') {
      if (isLoopbackHost(host)) return realConnect.apply(this, args);
      throw blocked(host, 'connection');
    }
    // The caller brings its own name lookup: allow it only when every address it gives is a loopback one.
    const checked = (hostname, options, callback) => {
      const cb = typeof options === 'function' ? options : callback;
      const o = typeof options === 'function' ? {} : options;
      lookup(hostname, o, (err, address, family) => {
        if (err) return cb(err);
        const list = Array.isArray(address) ? address.map((a) => a.address) : [address];
        if (!list.every((a) => LOOPBACK_ADDRESSES.has(String(a).toLowerCase()))) return cb(blocked(hostname, 'connection'));
        cb(null, address, family);
      });
    };
    opts.lookup = checked;
    return realConnect.apply(this, args);
  };
  guardedConnect[GUARD] = true;
  net.Socket.prototype.connect = guardedConnect;
}
