import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import OBSWebSocket from 'obs-websocket-js/json';
import { createPipeline } from './lib/pipeline.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.CLIPPEO_DATA_DIR ? path.resolve(process.env.CLIPPEO_DATA_DIR) : path.join(root, 'data');
const dataFile = path.join(dataDir, 'state.json');
const publicDir = path.join(root, 'public');
const port = Number(process.env.CLIPPEO_PORT || 4173);
const autoIntervalMs = Math.max(1000, Number(process.env.AUTO_INTERVAL_SECONDS || 60) * 1000);
const useObs = process.env.CLIPPEO_OBS === '1';
const obsUrl = process.env.OBS_URL || 'ws://127.0.0.1:4455';
const obsConfig = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'obs-studio', 'global.ini');
async function localObsPassword() {
  try {
    const ini = await fs.readFile(obsConfig, 'utf8');
    let inSection = false;
    for (const line of ini.split(/\r?\n/)) {
      if (/^\[[^\]]+\]$/.test(line)) inSection = line === '[OBSWebSocket]';
      else if (inSection && line.startsWith('ServerPassword=')) return line.slice('ServerPassword='.length).trim();
    }
    return '';
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}
const obsPassword = process.env.OBS_PASSWORD ?? await localObsPassword();
const obs = new OBSWebSocket();

let state = { token: crypto.randomBytes(24).toString('hex'), creators: [], clips: [], activeCreatorId: null, auto: { enabled: true, threshold: 65 } };
let obsConnected = false;
let replayActive = false;
let lastObsError = null;
let obsConnecting = null;
const pendingSaves = [];
let saveQueue = Promise.resolve();
let writeQueue = Promise.resolve();

try {
  const saved = JSON.parse(await fs.readFile(dataFile, 'utf8'));
  state = { ...state, ...saved, token: saved.token || state.token };
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
state.activeCreatorId = null;
// Versiones anteriores guardaban siempre enabled:false al reiniciar; esa marca no era una elección del usuario.
const legacyState = state.version !== 2;
state.version = 2;
state.auto = { enabled: legacyState ? true : state.auto?.enabled !== false, threshold: Number(state.auto?.threshold) || 65 };

function persist() {
  const snapshot = JSON.stringify(state, null, 2);
  writeQueue = writeQueue.then(async () => {
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(`${dataFile}.tmp`, snapshot);
    await fs.rename(`${dataFile}.tmp`, dataFile);
  });
  return writeQueue;
}

await persist();

function status() {
  return {
    obsConnected,
    replayActive,
    obsUrl,
    lastObsError,
    activeCreatorId: state.activeCreatorId,
    creators: state.creators,
    clips: state.clips,
    auto: { ...state.auto },
    pipeline: pipeline.status(),
    useObs,
    token: state.token
  };
}

function json(res, code, value, extraHeaders = {}) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders });
  res.end(JSON.stringify(value));
}

async function body(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 65536) throw new Error('Solicitud demasiado grande.');
  }
  try { return JSON.parse(raw || '{}'); }
  catch { throw new Error('JSON inválido.'); }
}

function auth(req) {
  return req.headers['x-clippeo-token'] === state.token;
}

function extensionHeaders(req) {
  const origin = req.headers.origin || '';
  if (origin.startsWith('chrome-extension://') || origin.startsWith('moz-extension://')) {
    return { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Content-Type, X-Clippeo-Token', 'Access-Control-Allow-Methods': 'POST, OPTIONS', Vary: 'Origin' };
  }
  return {};
}

function parseKickSlug(value) {
  try {
    const url = new URL(value);
    if (!['kick.com', 'www.kick.com'].includes(url.hostname)) return null;
    const slug = url.pathname.split('/').filter(Boolean)[0]?.toLowerCase();
    if (!slug || !/^[a-z0-9_-]{2,40}$/.test(slug)) return null;
    if (['categories', 'dashboard', 'browse', 'search', 'following', 'clips', 'video'].includes(slug)) return null;
    return slug;
  } catch { return null; }
}

async function connectObs() {
  if (!useObs || obsConnected) return;
  if (obsConnecting) return obsConnecting;
  obsConnecting = (async () => {
    try {
      await obs.connect(obsUrl, obsPassword);
      obsConnected = true;
      lastObsError = null;
      try {
        const response = await obs.call('GetReplayBufferStatus');
        replayActive = response.outputActive;
      } catch (error) {
        replayActive = false;
        lastObsError = error.message;
      }
    } catch (error) {
      obsConnected = false;
      replayActive = false;
      lastObsError = error.message;
    } finally { obsConnecting = null; }
  })();
  return obsConnecting;
}

obs.on('ConnectionClosed', () => { obsConnected = false; replayActive = false; });
obs.on('ReplayBufferStateChanged', event => { replayActive = event.outputActive; });
obs.on('ReplayBufferSaved', async event => {
  const pending = pendingSaves.shift();
  if (pending?.resolve) {
    pending.resolve(event.savedReplayPath);
    return;
  }
  const creator = state.creators.find(item => item.id === pending?.creatorId);
  const clip = {
    id: crypto.randomUUID(),
    creatorId: pending?.creatorId || null,
    creatorName: creator?.name || 'Sin asignar',
    path: event.savedReplayPath,
    createdAt: new Date().toISOString()
  };
  state.clips.unshift(clip);
  await persist();
});

async function activateCreator(id) {
  const creator = state.creators.find(item => item.id === id);
  if (!creator) throw new Error('Creador no encontrado.');
  await connectObs();
  if (!obsConnected) throw new Error(`OBS no está conectado: ${lastObsError || 'revisa WebSocket'}`);
  if (replayActive && state.activeCreatorId !== id) {
    await obs.call('StopReplayBuffer');
    replayActive = false;
  }
  if (!replayActive) {
    await obs.call('StartReplayBuffer');
    replayActive = true;
  }
  state.activeCreatorId = id;
    await persist();
  return creator;
}

async function requestReplay() {
  if (!state.activeCreatorId) throw new Error('Selecciona un creador primero.');
  await connectObs();
  if (!obsConnected || !replayActive) throw new Error('El Replay Buffer de OBS no está activo.');
  const task = async () => new Promise(async (resolve, reject) => {
    const pending = { creatorId: state.activeCreatorId, resolve, reject };
    const timer = setTimeout(() => {
      const index = pendingSaves.indexOf(pending);
      if (index !== -1) pendingSaves.splice(index, 1);
      reject(new Error('OBS no confirmó el archivo del Replay Buffer.'));
    }, 20000);
    pending.resolve = path => { clearTimeout(timer); resolve(path); };
    pendingSaves.push(pending);
    try { await obs.call('SaveReplayBuffer'); }
    catch (error) {
      clearTimeout(timer);
      const index = pendingSaves.indexOf(pending);
      if (index !== -1) pendingSaves.splice(index, 1);
      reject(error);
    }
  });
  const result = saveQueue.then(task, task);
  saveQueue = result.catch(() => {});
  return result;
}

async function saveClip() {
  const creatorId = state.activeCreatorId;
  const savedPath = await requestReplay();
  const creator = state.creators.find(item => item.id === creatorId);
  const clip = {
    id: crypto.randomUUID(), creatorId, creatorName: creator?.name || 'Sin asignar',
    path: savedPath, createdAt: new Date().toISOString(), source: 'manual'
  };
  state.clips.unshift(clip);
  await persist();
  return clip;
}

const pipeline = createPipeline({ state, persist, dataDir, root, intervalMs: autoIntervalMs, watchIntervalMs: Number(process.env.WATCH_INTERVAL_SECONDS || 45) * 1000 });

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  const cors = extensionHeaders(req);
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
  try {
    if (url.pathname === '/api/state' && req.method === 'GET') {
      await connectObs();
      return json(res, 200, status());
    }
    if (url.pathname.startsWith('/api/') && req.method !== 'GET') {
      if (!auth(req)) return json(res, 401, { error: 'Token incorrecto.' }, cors);
      const input = await body(req);
      if (url.pathname === '/api/creators' && req.method === 'POST') {
        const name = String(input.name || '').trim().slice(0, 80);
        const slug = String(input.slug || '').trim().toLowerCase().replace(/^@/, '');
        if (!name || !/^[a-z0-9_-]{2,40}$/.test(slug)) throw new Error('Escribe un nombre y un usuario válido de Kick.');
        if (state.creators.some(item => item.slug === slug)) throw new Error('Ese canal ya está agregado.');
        const creator = { id: crypto.randomUUID(), name, slug };
        state.creators.push(creator);
        await persist();
        return json(res, 201, creator, cors);
      }
      if (url.pathname === '/api/activate' && req.method === 'POST') {
        const creator = await activateCreator(input.creatorId);
        return json(res, 200, { creator }, cors);
      }
      if (url.pathname === '/api/browser' && req.method === 'POST') {
        const slug = parseKickSlug(input.url);
        const creator = state.creators.find(item => item.slug === slug);
        if (!creator) return json(res, 200, { matched: false }, cors);
        if (state.activeCreatorId !== creator.id || !replayActive) await activateCreator(creator.id);
        return json(res, 200, { matched: true, creator }, cors);
      }
      if (url.pathname === '/api/clip' && req.method === 'POST') {
        const clip = await saveClip();
        return json(res, 201, { message: 'Clip guardado.', clip }, cors);
      }
      if (url.pathname === '/api/auto' && req.method === 'POST') {
        state.auto.enabled = Boolean(input.enabled);
        if (Number.isInteger(input.threshold) && input.threshold >= 30 && input.threshold <= 90) state.auto.threshold = input.threshold;
        await persist();
        return json(res, 200, { auto: status().auto }, cors);
      }
    }
    if (req.method !== 'GET') return json(res, 404, { error: 'Ruta no encontrada.' });
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (!['index.html', 'app.js', 'style.css'].includes(file)) return json(res, 404, { error: 'Ruta no encontrada.' });
    const mime = { 'index.html': 'text/html', 'app.js': 'text/javascript', 'style.css': 'text/css' }[file];
    const content = await fs.readFile(path.join(publicDir, file));
    res.writeHead(200, { 'Content-Type': `${mime}; charset=utf-8`, 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'self'; connect-src 'self'; style-src 'self'; script-src 'self'" });
    res.end(content);
  } catch (error) {
    json(res, 400, { error: error.message }, cors);
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`CLIPPEO listo en http://127.0.0.1:${port}`);
});

if (useObs) setInterval(connectObs, 5000).unref();
pipeline.start();

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => { await pipeline.stop(); process.exit(0); });
}
