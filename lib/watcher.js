import { EventEmitter } from 'node:events';

const HEADERS = { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) CLIPPEO', Accept: 'application/json' };

// Consulta el endpoint público de canal de Kick (no requiere credenciales).
export async function fetchChannel(slug, fetchImpl = fetch) {
  const response = await fetchImpl(`https://kick.com/api/v2/channels/${encodeURIComponent(slug)}`, { headers: HEADERS, signal: AbortSignal.timeout(15000) });
  if (response.status === 404) return { slug, live: false, missing: true };
  if (!response.ok) { const error = new Error(`Kick respondió ${response.status}`); error.status = response.status; throw error; }
  const data = await response.json();
  const live = data.livestream?.is_live === true;
  return {
    slug,
    live,
    chatroomId: data.chatroom?.id ?? null,
    viewers: live ? data.livestream.viewer_count : 0,
    title: live ? data.livestream.session_title : null,
    startedAt: live ? data.livestream.start_time : null
  };
}

// Vigila qué creadores registrados están en vivo y emite 'live' / 'offline'.
export class Watcher extends EventEmitter {
  constructor({ getCreators, intervalMs = 45000, log = console.log, fetchChannelImpl = fetchChannel }) {
    super();
    this.getCreators = getCreators;
    this.intervalMs = intervalMs;
    this.log = log;
    this.fetchChannel = fetchChannelImpl;
    this.live = new Map(); // creatorId -> info
    this.misses = new Map();
    this.backoff = 0;
    this.timer = null;
    this.lastError = null;
  }

  start() { this.tick(); }
  stop() { clearTimeout(this.timer); this.timer = null; }

  async tick() {
    let rateLimited = false;
    for (const creator of this.getCreators()) {
      try {
        const info = await this.fetchChannel(creator.slug);
        this.lastError = null;
        if (info.live) {
          this.misses.set(creator.id, 0);
          const known = this.live.get(creator.id);
          this.live.set(creator.id, { ...known, ...info });
          if (!known) this.emit('live', creator, info);
        } else if (this.live.has(creator.id)) {
          // Exige 2 lecturas offline seguidas para evitar cortes por fallos puntuales.
          const misses = (this.misses.get(creator.id) || 0) + 1;
          this.misses.set(creator.id, misses);
          if (misses >= 2) { this.live.delete(creator.id); this.misses.delete(creator.id); this.emit('offline', creator); }
        }
      } catch (error) {
        this.lastError = error.message;
        if (error.status === 429 || error.status >= 500 || error.status === 403) rateLimited = true;
        this.log(`[watcher] ${creator.slug}: ${error.message}`);
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    this.backoff = rateLimited ? Math.min(this.backoff + 1, 5) : 0;
    this.timer = setTimeout(() => this.tick(), this.intervalMs * 2 ** this.backoff);
  }
}
