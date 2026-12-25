const tokenInput = document.getElementById('token');
const message = document.getElementById('message');
chrome.storage.local.get('token').then(({ token }) => { tokenInput.value = token || ''; });

document.getElementById('save').addEventListener('click', async () => {
  const token = tokenInput.value.trim();
  await chrome.storage.local.set({ token });
  message.textContent = token ? 'Conectado. Abre un canal agregado en Kick.' : 'Pega el token del panel.';
  chrome.runtime.sendMessage('sync');
});

document.getElementById('clip').addEventListener('click', async () => {
  const { token } = await chrome.storage.local.get('token');
  if (!token) { message.textContent = 'Primero guarda el token.'; return; }
  try {
    const response = await fetch('http://127.0.0.1:4173/api/clip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Clippeo-Token': token },
      body: '{}'
    });
    const data = await response.json();
    message.textContent = response.ok ? 'OBS está guardando el clip.' : data.error;
  } catch { message.textContent = 'Abre la app local de CLIPPEO.'; }
});
