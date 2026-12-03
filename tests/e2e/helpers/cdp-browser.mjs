import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const DEFAULT_BROWSER_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

export function findBrowserExecutable(customPath) {
  if (customPath && fs.existsSync(customPath)) return customPath;
  for (const candidate of DEFAULT_BROWSER_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function killProcessTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } else {
      process.kill(pid, 'SIGKILL');
    }
  } catch {
    // Process already exited
  }
}

/**
 * Launches headless Chrome/Edge with CDP over Node 24 native WebSocket.
 * Supports Network.setCookie, Emulation.setDeviceMetricsOverride (375x812 & 1280x800),
 * Page.navigate, Runtime.evaluate, and scrollWidth <= innerWidth overflow checks.
 * Always kills browser process and deletes temporary profile dir in close().
 */
export async function launchCdpBrowser(options = {}) {
  const executablePath = findBrowserExecutable(options.executablePath);
  if (!executablePath) {
    throw new Error('No Chromium/Chrome/Edge executable found on disk for CDP UI tests.');
  }

  const width = options.width ?? 1280;
  const height = options.height ?? 800;
  const baseTmp = options.profileParentDir || os.tmpdir();
  const userDataDir = fs.mkdtempSync(path.join(baseTmp, 'ghoomar-e2e-cdp-'));

  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-sync',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    `--window-size=${width},${height}`,
    'about:blank',
  ];

  const proc = spawn(executablePath, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let wsBrowserEndpoint = '';
  let closed = false;
  let ws = null;

  const cleanup = async () => {
    if (closed) return;
    closed = true;
    try {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.close();
      }
    } catch {
      // ignore
    }
    killProcessTree(proc.pid);
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
    } catch {
      // best-effort profile cleanup
    }
  };

  try {
    wsBrowserEndpoint = await new Promise((resolve, reject) => {
      let stderrBuf = '';
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for CDP DevTools WebSocket URL. Stderr: ${stderrBuf.slice(-400)}`));
      }, 15000);

      const onData = (chunk) => {
        const text = chunk.toString('utf8');
        stderrBuf += text;
        const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s\r\n]+)/i);
        if (match) {
          clearTimeout(timer);
          proc.stderr.off('data', onData);
          resolve(match[1]);
        }
      };

      proc.stderr.on('data', onData);
      proc.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Browser exited prematurely with code ${code}. Stderr: ${stderrBuf.slice(-400)}`));
      });
    });

    const parsedWsUrl = new URL(wsBrowserEndpoint);
    const httpBase = `http://${parsedWsUrl.hostname}:${parsedWsUrl.port}`;

    // Discover or open a page target
    const targetsRes = await fetch(`${httpBase}/json/list`);
    const targets = await targetsRes.json();
    let pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (!pageTarget) {
      const newRes = await fetch(`${httpBase}/json/new?about:blank`, { method: 'PUT' });
      pageTarget = await newRes.json();
    }

    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error('Failed to acquire CDP page target WebSocket URL.');
    }

    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out connecting CDP WebSocket')), 10000);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener('error', (err) => {
        clearTimeout(timer);
        reject(new Error(`CDP WebSocket error: ${err?.message || 'unknown'}`));
      });
    });

    let nextCmdId = 1;
    const pending = new Map();
    const eventListeners = new Map();

    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(typeof event.data === 'string' ? event.data : event.data.toString('utf8'));
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject, timer } = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(timer);
        if (msg.error) {
          reject(new Error(`CDP error ${msg.error.code}: ${msg.error.message}`));
        } else {
          resolve(msg.result || {});
        }
        return;
      }
      if (msg.method && eventListeners.has(msg.method)) {
        for (const cb of eventListeners.get(msg.method)) {
          cb(msg.params || {});
        }
      }
    });

    const send = (method, params = {}, timeoutMs = 15000) => {
      return new Promise((resolve, reject) => {
        const id = nextCmdId++;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`CDP command ${method} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        ws.send(JSON.stringify({ id, method, params }));
      });
    };

    const waitForEvent = (method, timeoutMs = 15000) => {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const list = eventListeners.get(method) || [];
          eventListeners.set(
            method,
            list.filter((fn) => fn !== handler)
          );
          reject(new Error(`Timed out waiting for CDP event ${method}`));
        }, timeoutMs);
        const handler = (params) => {
          clearTimeout(timer);
          const list = eventListeners.get(method) || [];
          eventListeners.set(
            method,
            list.filter((fn) => fn !== handler)
          );
          resolve(params);
        };
        const list = eventListeners.get(method) || [];
        list.push(handler);
        eventListeners.set(method, list);
      });
    };

    await send('Page.enable');
    await send('Network.enable');
    await send('Runtime.enable');

    const setViewport = async (vpWidth, vpHeight, opts = {}) => {
      const mobile = opts.mobile ?? vpWidth <= 500;
      await send('Emulation.setDeviceMetricsOverride', {
        width: vpWidth,
        height: vpHeight,
        deviceScaleFactor: opts.deviceScaleFactor ?? (mobile ? 2 : 1),
        mobile,
      });
    };

    await setViewport(width, height);

    const setCookies = async (cookies, url) => {
      for (const c of cookies) {
        const ok = await send('Network.setCookie', {
          name: c.name,
          value: c.value,
          url: c.url || url,
          path: c.path || '/',
        });
        if (ok && ok.success === false) {
          throw new Error(`Network.setCookie failed for ${c.name}`);
        }
      }
    };

    const evaluate = async (fnOrExpression, ...args) => {
      const expression =
        typeof fnOrExpression === 'function'
          ? `(${fnOrExpression.toString()})(${args.map((a) => JSON.stringify(a)).join(',')})`
          : String(fnOrExpression);

      const res = await send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (res.exceptionDetails) {
        const desc =
          res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          'Runtime evaluation exception';
        throw new Error(desc);
      }
      return res.result ? res.result.value : undefined;
    };

    const goto = async (url, opts = {}) => {
      const timeoutMs = opts.timeoutMs ?? 20000;
      const waitUntilIdleMs = opts.waitUntilIdleMs ?? 800;
      const loadPromise = waitForEvent('Page.loadEventFired', timeoutMs).catch(() => null);
      await send('Page.navigate', { url }, timeoutMs);
      await loadPromise;
      await sleep(waitUntilIdleMs);
    };

    const waitForSelector = async (selector, timeoutMs = 10000) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const found = await evaluate((sel) => Boolean(document.querySelector(sel)), selector);
        if (found) return true;
        await sleep(150);
      }
      throw new Error(`Timed out waiting for selector: ${selector}`);
    };

    const checkHorizontalOverflow = async () => {
      return evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        clientWidth: document.documentElement.clientWidth,
        hasOverflow: document.documentElement.scrollWidth > window.innerWidth,
      }));
    };

    const page = {
      send,
      setViewport,
      setCookies,
      goto,
      evaluate,
      waitForSelector,
      checkHorizontalOverflow,
    };

    return { page, close: cleanup };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
