import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
export const SEGMENT_SECONDS = 30;

// Epoch (segundos) del inicio de un segmento a partir de su nombre seg-YYYYmmdd-HHMMSS.ts (hora local).
export function segmentEpoch(name) {
  const m = /^seg-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.ts$/.exec(name);
  if (!m) return null;
  return Math.floor(new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() / 1000);
}

// Graba un directo de Kick en segmentos de 30 s sin recodificar y reinicia si se corta.
export class Recorder {
  constructor({ slug, dir, retainSeconds = 1200, log = console.log }) {
    this.slug = slug;
    this.dir = dir;
    this.retainSeconds = retainSeconds;
    this.log = log;
    this.stopped = true;
    this.proc = null;
    this.failures = 0;
    this.startedAt = null;
  }

  get recording() { return Boolean(this.proc); }

  async start() {
    if (!this.stopped) return;
    this.stopped = false;
    await fs.mkdir(this.dir, { recursive: true });
    this.cleanTimer = setInterval(() => this.clean().catch(() => {}), 60000);
    this.loop();
  }

  async stop({ purge = true } = {}) {
    this.stopped = true;
    clearInterval(this.cleanTimer);
    clearTimeout(this.retryTimer);
    if (this.proc) this.proc.kill('SIGINT');
    this.proc = null;
    if (purge) await fs.rm(this.dir, { recursive: true, force: true });
  }

  async streamUrl() {
    const { stdout } = await execFileAsync('yt-dlp', [
      '-g', '-f', 'best[height<=720]/best', '--no-warnings', `https://kick.com/${this.slug}`
    ], { timeout: 45000 });
    const url = stdout.trim().split('\n')[0];
    if (!url) throw new Error('yt-dlp no devolvió una URL.');
    return url;
  }

  async loop() {
    if (this.stopped) return;
    let url;
    try { url = await this.streamUrl(); }
    catch (error) {
      this.failures += 1;
      this.log(`[rec:${this.slug}] sin URL de stream: ${error.message.split('\n')[0]}`);
      return this.retry();
    }
    const started = Date.now();
    this.startedAt ??= started;
    this.proc = spawn('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-reconnect', '1', '-reconnect_streamed', '1',
      '-reconnect_delay_max', '10', '-i', url, '-map', '0:v:0', '-map', '0:a?', '-c', 'copy',
      '-f', 'segment', '-segment_time', String(SEGMENT_SECONDS), '-reset_timestamps', '1',
      '-strftime', '1', path.join(this.dir, 'seg-%Y%m%d-%H%M%S.ts')
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    this.proc.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-400); });
    this.proc.on('close', code => {
      this.proc = null;
      if (this.stopped) return;
      // Un proceso que vivió más de un minuto cuenta como sano.
      this.failures = Date.now() - started > 60000 ? 0 : this.failures + 1;
      this.log(`[rec:${this.slug}] ffmpeg terminó (${code}) ${stderr.trim()}`);
      this.retry();
    });
    this.log(`[rec:${this.slug}] grabando`);
  }

  retry() {
    if (this.stopped) return;
    const delay = Math.min(60000, 3000 * 2 ** Math.min(this.failures, 5));
    this.retryTimer = setTimeout(() => this.loop(), delay);
  }

  // Segmentos completos (todos menos el que se está escribiendo), ordenados.
  async segments() {
    let names;
    try { names = await fs.readdir(this.dir); } catch { return []; }
    const list = names.map(name => ({ name, epoch: segmentEpoch(name) }))
      .filter(item => item.epoch !== null).sort((a, b) => a.epoch - b.epoch);
    return this.proc ? list.slice(0, -1) : list;
  }

  async clean() {
    const cutoff = Date.now() / 1000 - this.retainSeconds;
    for (const item of await this.segments()) {
      if (item.epoch < cutoff) await fs.rm(path.join(this.dir, item.name), { force: true });
    }
  }

  // Une los segmentos continuos de los últimos `seconds` en un solo archivo.
  async buildWindow(seconds, output) {
    const all = await this.segments();
    const cutoff = Date.now() / 1000 - seconds;
    let recent = all.filter(item => item.epoch >= cutoff);
    // Si hay un hueco (reconexión), solo usa lo posterior al último hueco.
    for (let i = recent.length - 1; i > 0; i -= 1) {
      if (recent[i].epoch - recent[i - 1].epoch > SEGMENT_SECONDS + 10) { recent = recent.slice(i); break; }
    }
    if (recent.length < 3) return null;
    const list = `${output}.txt`;
    await fs.writeFile(list, recent.map(item => `file '${path.join(this.dir, item.name)}'`).join('\n'));
    await execFileAsync('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', output], { timeout: 60000 });
    await fs.rm(list, { force: true });
    return { path: output, startEpoch: recent[0].epoch, count: recent.length };
  }
}
