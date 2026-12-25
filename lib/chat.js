// Escucha el chat público de Kick (Pusher) y guarda actividad por segundo.
const PUSHER_URL = 'wss://ws-us2.pusher.com/app/32cbd69e4b950bf97679?protocol=7&client=js&version=8.4.0-rc2&flash=false';
const EMOTE_RE = /\[emote:\d+:[^\]]+\]/;
const KEEP_SECONDS = 1800;

export class ChatListener {
  constructor({ slug, chatroomId, log = console.log }) {
    this.slug = slug;
    this.chatroomId = chatroomId;
    this.log = log;
    this.buckets = new Map(); // epoch -> { msgs, users:Set, emotes }
    this.ws = null;
    this.stopped = true;
    this.failures = 0;
    this.connectedSince = null;
    this.total = 0;
  }

  get connected() { return this.ws?.readyState === 1 && this.connectedSince !== null; }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    clearInterval(this.pruneTimer);
    try { this.ws?.close(); } catch {}
    this.ws = null;
  }

  connect() {
    if (this.stopped) return;
    const ws = new WebSocket(PUSHER_URL);
    this.ws = ws;
    ws.onmessage = event => this.onFrame(ws, String(event.data));
    ws.onerror = () => {};
    ws.onclose = () => {
      this.connectedSince = null;
      clearInterval(this.pruneTimer);
      if (this.stopped || this.ws !== ws) return;
      this.failures += 1;
      this.retryTimer = setTimeout(() => this.connect(), Math.min(60000, 2000 * 2 ** Math.min(this.failures, 5)));
    };
  }

  onFrame(ws, raw) {
    let frame;
    try { frame = JSON.parse(raw); } catch { return; }
    if (frame.event === 'pusher:connection_established') {
      ws.send(JSON.stringify({ event: 'pusher:subscribe', data: { auth: '', channel: `chatrooms.${this.chatroomId}.v2` } }));
    } else if (frame.event === 'pusher_internal:subscription_succeeded') {
      this.connectedSince = Date.now() / 1000;
      this.failures = 0;
      this.pruneTimer = setInterval(() => this.prune(), 60000);
      this.log(`[chat:${this.slug}] conectado`);
    } else if (frame.event === 'pusher:error' && frame.data?.code === 4001) {
      // Kick migró su chat en tiempo real; sin esta señal el detector usa solo audio y escena.
      this.stopped = true;
      this.unavailable = true;
      this.log(`[chat:${this.slug}] proveedor de chat no disponible (clave de Pusher obsoleta); se usará audio y escena`);
      try { ws.close(); } catch {}
    } else if (frame.event === 'pusher:ping') {
      ws.send(JSON.stringify({ event: 'pusher:pong', data: {} }));
    } else if (frame.event === 'App\\Events\\ChatMessageEvent') {
      try { this.onMessage(JSON.parse(frame.data)); } catch {}
    }
  }

  onMessage(message) {
    const second = Math.floor(Date.now() / 1000);
    let bucket = this.buckets.get(second);
    if (!bucket) { bucket = { msgs: 0, users: new Set(), emotes: 0 }; this.buckets.set(second, bucket); }
    bucket.msgs += 1;
    this.total += 1;
    if (message.sender?.id) bucket.users.add(message.sender.id);
    const content = String(message.content || '');
    if (EMOTE_RE.test(content)) bucket.emotes += 1;
  }

  prune() {
    const cutoff = Date.now() / 1000 - KEEP_SECONDS;
    for (const key of this.buckets.keys()) if (key < cutoff) this.buckets.delete(key);
  }

  // Mensajes/s recientes (para el panel).
  recentRate(seconds = 10) {
    const now = Math.floor(Date.now() / 1000);
    let sum = 0;
    for (let t = now - seconds; t < now; t += 1) sum += this.buckets.get(t)?.msgs || 0;
    return sum / seconds;
  }

  // Series alineadas a [startEpoch, startEpoch + seconds). Solo "available" si el chat cubrió la ventana.
  series(startEpoch, seconds) {
    const msgs = [], users = [], emotes = [];
    for (let t = startEpoch; t < startEpoch + seconds; t += 1) {
      const bucket = this.buckets.get(t);
      msgs.push(bucket?.msgs || 0);
      users.push(bucket?.users.size || 0);
      emotes.push(bucket?.emotes || 0);
    }
    const covered = this.connectedSince !== null && this.connectedSince <= startEpoch + seconds * 0.25;
    return { start: startEpoch, available: covered && this.total > 0, msgs, users, emotes };
  }
}
