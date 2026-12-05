import { apiOrigin } from './toy-config.js';

const saveKey = 'outpost-save-access-v1';
const gate = document.querySelector('#toy-connect');
const status = gate.querySelector('[role=status]');
const connect = gate.querySelector('button');
let accessKey;

export function toyAsset(path) {
  if (!path) return path;
  if (/^\/?(?:media|icons|safebox|slot-placeholder)\//.test(path)) {
    return new URL(path.replace(/^\/?/, '/'), apiOrigin).href;
  }
  return path;
}

export function toyFetch(path, options = {}) {
  const route = /^\/?api\/(lobby|inventory|market)(\?.*)?$/.exec(path);
  if (!route || !accessKey) return Promise.resolve(new Response(null, {status: 403}));
  return request('/api/toy/' + route[1] + (route[2] || ''), options, accessKey);
}

function request(path, options, key) {
  const headers = new Headers(options.headers);
  headers.set('Authorization', 'Bearer ' + key);
  return fetch(new URL(path, apiOrigin), {
    ...options, headers, credentials: 'omit', redirect: 'error',
    signal: AbortSignal.timeout(15000)
  });
}

async function loadSave() {
  const sdk = window.toy;
  if (typeof sdk?.getCloudStorage !== 'function') {
    throw new Error('Toy SDK 未加载，请在哔哩哔哩内打开并重试。');
  }
  const saved = await sdk.getCloudStorage([saveKey]);
  if (Object.hasOwn(saved, saveKey)) {
    if (!/^[a-f0-9]{64}$/.test(saved[saveKey])) throw new Error('云存档标识无效，请联系作者。');
    return saved[saveKey];
  }
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const firstKey = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  await sdk.setCloudStorage({[saveKey]: firstKey});
  const confirmed = await sdk.getCloudStorage([saveKey]);
  if (!/^[a-f0-9]{64}$/.test(confirmed[saveKey])) throw new Error('云存档暂未同步，请重试。');
  return confirmed[saveKey];
}

async function start() {
  connect.disabled = true;
  status.textContent = '正在读取哔哩哔哩云存档…';
  try {
    const key = await loadSave();
    status.textContent = '正在连接游戏服务器…';
    const response = await request('/api/toy/session', {method: 'POST'}, key);
    if (!response.ok) throw new Error('游戏服务器未接受连接，请稍后重试。');
    accessKey = key;
    await import('./lobby.js');
    gate.hidden = true;
  } catch (error) {
    status.textContent = error?.type === 'not_logged_in'
      ? '请先登录哔哩哔哩账号，再回来读取存档。'
      : error instanceof Error ? error.message : '云存档读取失败，请重试。';
    connect.disabled = false;
  }
}

connect.addEventListener('click', start);
void start();
