let token = '';
let autoEnabled = false;
const $ = id => document.getElementById(id);

function show(message, error = false) {
  const notice = $('notice');
  notice.textContent = message;
  notice.classList.toggle('error', error);
  notice.hidden = false;
  clearTimeout(show.timer);
  show.timer = setTimeout(() => { notice.hidden = true; }, 5000);
}

async function api(route, payload) {
  const response = await fetch(route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Clippeo-Token': token },
    body: JSON.stringify(payload)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'No se pudo completar la acción.');
  return data;
}

async function refresh() {
  try {
    const response = await fetch('/api/state');
    const data = await response.json();
    token = data.token;
    $('token').textContent = token;
    const live = data.pipeline.live;
    const status = $('obs-status');
    status.className = `status ${data.pipeline.watcherError ? 'bad' : 'ok'}`;
    status.textContent = data.pipeline.watcherError ? 'Sin conexión con Kick' : (live.length ? `${live.length} en vivo · grabando` : 'Vigilando directos');
    status.title = data.pipeline.watcherError || '';
    $('save-clip').hidden = !data.useObs;
    $('save-clip').disabled = !(data.obsConnected && data.replayActive && data.activeCreatorId);
    autoEnabled = data.auto.enabled;
    $('toggle-auto').textContent = autoEnabled ? 'Pausar detección' : 'Reanudar detección';
    $('auto-threshold').value = String(data.auto.threshold);
    $('auto-status').textContent = autoEnabled
      ? 'Activa. CLIPPEO graba los directos de tus creadores y guarda clips de 1 a 2 minutos cuando detecta un momento fuerte.'
      : 'En pausa. Los directos se siguen vigilando pero no se generan clips.';
    const result = data.pipeline.lastResult;
    $('auto-result').textContent = result
      ? (result.error ? `Error: ${result.error}` : result.selected ? `Último clip: ${result.creatorName} · ${Math.round(result.duration)} s · puntuación ${result.score}/100` : `Último análisis (${result.creatorName}): sin clip · puntuación ${result.score ?? 0}/100`)
      : 'Todavía no hay análisis. Empieza cuando un creador registrado esté en vivo.';
    $('creator-count').textContent = data.creators.length;
    $('clip-count').textContent = data.clips.length;
    renderCreators(data);
    renderClips(data.clips);
  } catch (error) { show(error.message, true); }
}

function renderCreators(data) {
  const list = $('creators');
  list.replaceChildren();
  if (!data.creators.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = 'Agrega tu primer creador para comenzar.';
    list.append(empty);
  }
  for (const creator of data.creators) {
    const row = document.createElement('div');
    const entry = data.pipeline.live.find(item => item.creatorId === creator.id);
    row.className = `creator${entry ? ' active' : ''}`;
    const info = document.createElement('div');
    const name = document.createElement('strong');
    name.textContent = creator.name;
    const slug = document.createElement('small');
    const chat = entry && entry.chatConnected ? ` · chat ${entry.chatRate}/s` : '';
    slug.textContent = `kick.com/${creator.slug}${entry ? ` · En vivo · ${entry.viewers ?? '?'} espectadores${entry.recording ? ' · Grabando' : ''}${chat}` : ' · Sin directo'}`;
    info.append(name, slug);
    row.append(info);
    list.append(row);
  }
}

function renderClips(clips) {
  const list = $('clips');
  list.replaceChildren();
  if (!clips.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = 'Todavía no hay clips. Aparecerán aquí cuando un creador esté en vivo y ocurra un momento fuerte.';
    list.append(empty);
  }
  for (const clip of clips.slice(0, 30)) {
    const row = document.createElement('div');
    row.className = 'clip';
    const name = document.createElement('strong');
    name.textContent = clip.creatorName;
    const date = document.createElement('small');
    date.textContent = `${new Date(clip.createdAt).toLocaleString('es-DO')}${clip.source === 'auto' ? ` · ${Math.round(clip.duration || 0)} s · Automático ${clip.score}/100` : clip.source === 'test' ? ' · Prueba de conexión' : ''}`;
    const file = document.createElement('div');
    file.className = 'clip-path';
    file.textContent = clip.path;
    row.append(name, date, file);
    list.append(row);
  }
}

$('add-creator').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('button');
  submit.disabled = true;
  try {
    await api('/api/creators', { name: form.elements.name.value, slug: form.elements.slug.value });
    form.reset();
    show('Creador agregado.');
    await refresh();
  } catch (error) { show(error.message, true); }
  finally { submit.disabled = false; }
});

$('save-clip').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try { await api('/api/clip', {}); show('Clip guardado.'); await refresh(); }
  catch (error) { show(error.message, true); }
  finally { setTimeout(refresh, 1000); }
});

$('toggle-auto').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await api('/api/auto', { enabled: !autoEnabled, threshold: Number($('auto-threshold').value) });
    show(autoEnabled ? 'Detección en pausa.' : 'Detección reanudada.');
    await refresh();
  } catch (error) { show(error.message, true); }
  finally { button.disabled = false; }
});

$('copy-token').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(token); show('Token copiado. Pégalo en la extensión de Chrome.'); }
  catch { show('No se pudo copiar el token.', true); }
});

refresh();
setInterval(refresh, 4000);
