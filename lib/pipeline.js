import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Watcher } from './watcher.js';
import { Recorder } from './recorder.js';
import { ChatListener } from './chat.js';

const execFileAsync = promisify(execFile);
const WINDOW_SECONDS = 720;
const COOLDOWN_PAD = 30;

// Orquesta vigilante -> grabador + chat -> detector -> clips, sin intervención manual.
export function createPipeline({ state, persist, dataDir, root, log = console.log, intervalMs = 60000, watchIntervalMs = 45000 }) {
  const sessions = new Map(); // creatorId -> sesión de directo
  const watcher = new Watcher({ getCreators: () => state.creators, intervalMs: watchIntervalMs, log });
  const scratch = path.join(dataDir, 'tmp');
  let lastResult = null;

  async function startSession(creator, info) {
    if (sessions.has(creator.id)) return;
    const recorder = new Recorder({ slug: creator.slug, dir: path.join(dataDir, 'rec', creator.slug), log });
    const chat = info.chatroomId ? new ChatListener({ slug: creator.slug, chatroomId: info.chatroomId, log }) : null;
    const session = { creator, recorder, chat, excluded: [], busy: false, lastResult: null, timer: null };
    sessions.set(creator.id, session);
    log(`[pipeline] ${creator.name} está en vivo`);
    await recorder.start();
    chat?.start();
    session.timer = setInterval(() => analyze(session).catch(() => {}), intervalMs);
  }

  async function endSession(creator) {
    const session = sessions.get(creator.id);
    if (!session) return;
    clearInterval(session.timer);
    log(`[pipeline] ${creator.name} terminó el directo`);
    // Análisis final con lo que quede grabado, luego limpieza.
    await recorder_stop(session);
    sessions.delete(creator.id);
  }

  async function recorder_stop(session) {
    session.recorder.stopped = true;
    if (session.recorder.proc) session.recorder.proc.kill('SIGINT');
    await new Promise(resolve => setTimeout(resolve, 1500));
    try { await analyze(session, { final: true }); } catch {}
    session.chat?.stop();
    await session.recorder.stop();
  }

  async function analyze(session, { final = false } = {}) {
    if (!state.auto.enabled || session.busy) return;
    session.busy = true;
    const { creator, recorder, chat } = session;
    const window = path.join(scratch, `${creator.slug}-window.ts`);
    try {
      await fs.mkdir(scratch, { recursive: true });
      const built = await recorder.buildWindow(WINDOW_SECONDS, window);
      if (!built) { session.lastResult = { selected: false, reason: 'reuniendo video', at: new Date().toISOString() }; return; }
      const args = [
        path.join(root, 'autoclip.py'), window,
        '--output-dir', path.join(dataDir, 'clips', creator.slug),
        '--threshold', String(state.auto.threshold),
        '--window-start', String(built.startEpoch),
        '--prefix', creator.slug
      ];
      if (final) args.push('--final');
      for (const [start, end] of session.excluded) args.push('--exclude', `${start},${end}`);
      if (chat) {
        const seconds = built.count * 30;
        const chatFile = path.join(scratch, `${creator.slug}-chat.json`);
        await fs.writeFile(chatFile, JSON.stringify(chat.series(built.startEpoch, seconds)));
        args.push('--chat', chatFile);
      }
      const { stdout } = await execFileAsync('python3', args, { timeout: 180000, maxBuffer: 1024 * 1024 });
      const result = JSON.parse(stdout.trim());
      session.lastResult = { ...result, at: new Date().toISOString() };
      lastResult = { ...session.lastResult, creatorName: creator.name };
      if (result.selected) {
        session.excluded.push([result.startEpoch - COOLDOWN_PAD, result.endEpoch + COOLDOWN_PAD]);
        state.clips.unshift({
          id: crypto.randomUUID(), creatorId: creator.id, creatorName: creator.name,
          path: result.path, createdAt: new Date().toISOString(), source: 'auto',
          score: result.score, duration: result.duration, signals: result.moment
        });
        await persist();
        log(`[pipeline] clip de ${creator.name}: ${result.duration}s, puntuación ${result.score}`);
      }
    } catch (error) {
      session.lastResult = { error: error.stderr?.toString().trim() || error.message, at: new Date().toISOString() };
      lastResult = { ...session.lastResult, creatorName: creator.name };
      log(`[pipeline] análisis de ${creator.name} falló: ${session.lastResult.error}`);
    } finally {
      await fs.rm(window, { force: true });
      session.busy = false;
    }
  }

  watcher.on('live', (creator, info) => startSession(creator, info).catch(error => log(`[pipeline] ${error.message}`)));
  watcher.on('offline', creator => endSession(creator).catch(error => log(`[pipeline] ${error.message}`)));

  return {
    start: () => watcher.start(),
    async stop() {
      watcher.stop();
      for (const session of sessions.values()) {
        clearInterval(session.timer);
        session.chat?.stop();
        await session.recorder.stop({ purge: false });
      }
      sessions.clear();
    },
    status() {
      return {
        watcherError: watcher.lastError,
        lastResult,
        live: [...sessions.values()].map(({ creator, recorder, chat, lastResult: result }) => ({
          creatorId: creator.id,
          viewers: watcher.live.get(creator.id)?.viewers ?? null,
          title: watcher.live.get(creator.id)?.title ?? null,
          recording: recorder.recording,
          chatConnected: chat?.connected ?? false,
          chatRate: chat ? Math.round(chat.recentRate() * 10) / 10 : null,
          lastResult: result
        }))
      };
    }
  };
}
