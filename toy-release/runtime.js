import { apiOrigin } from './toy-config.js';
import {finishGameLoading, lobbyResources} from './game-loading.js';

const saveKey = 'outpost-save-access-v1';
const guestStorage = 'outpost-toy-guest';
const gate = document.querySelector('#toy-connect');
const status = gate.querySelector('[role=status]');
const connect = document.getElementById('toy-login');
const guest = document.getElementById('toy-guest');
const loginLink = document.getElementById('toy-login-link');
const credentialPattern = /^[a-f0-9]{64}$/;
let session;
let restoredGuest;
let requestVersion=0;
let appStarted=false;
let profileRequest;
let playerProfile;
try {restoredGuest=sessionStorage.getItem(guestStorage);} catch {}

export function toyFetch(path, options = {}) {
  const route = /^\/?api\/(lobby|inventory|market|mail|activity|profile|raid(?:\/(?:bag|stream))?)(\?.*)?$/.exec(path);
  if (!route || !session) return Promise.resolve(new Response(null, {status:403}));
  return request('/api/toy/' + route[1] + (route[2] || ''), options, session);
}

function request(path, options, {key,guestMode}) {
  const headers = new Headers(options.headers);
  headers.set('Authorization', (guestMode ? 'Guest ' : 'Bearer ') + key);
  return fetch(new URL(path, apiOrigin), {
    ...options, headers, credentials: 'omit', redirect: 'error',
    signal: options.signal ?? (path.endsWith('/stream') ? undefined : AbortSignal.timeout(15000))
  });
}

function newCredential() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function loadSave(allowCreation) {
  const sdk = window.toy;
  if (typeof sdk?.getCloudStorage !== 'function') {
    throw new Error('Toy SDK 未加载，请在哔哩哔哩内打开并重试。');
  }
  const saved = await sdk.getCloudStorage([saveKey]);
  if (saved && Object.hasOwn(saved, saveKey)) {
    if (!credentialPattern.test(saved[saveKey])) throw new Error('云存档标识无效，请联系作者。');
    return saved[saveKey];
  }
  if (!allowCreation) return null;
  const firstKey = newCredential();
  await sdk.setCloudStorage({[saveKey]: firstKey});
  const confirmed = await sdk.getCloudStorage([saveKey]);
  if (!credentialPattern.test(confirmed?.[saveKey])) throw new Error('云存档暂未同步，请重试。');
  return confirmed[saveKey];
}

function profileAvatar(value) {
  if (typeof value!=='string') return '';
  try {
    const url=new URL(value.startsWith('//') ? 'https:'+value : value);
    return url.protocol==='https:' && /(^|\.)(hdslb\.com|biliimg\.com)$/.test(url.hostname)
      && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

async function showToyProfile() {
  if (!appStarted||!session||session.guestMode||typeof window.toy?.getUserProfile!=='function') return;
  if (profileRequest) return;
  try {
    if (!playerProfile) {
      profileRequest=window.toy.getUserProfile();
      const result=await profileRequest;
      const nickname=typeof result?.nickname==='string' ? result.nickname.trim().slice(0,64) : '';
      const avatar=profileAvatar(result?.avatar);
      if (nickname) {
        const response=await toyFetch('/api/profile',{method:'PATCH',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({nickname,avatar})});
        if (!response.ok) return;
        playerProfile={nickname,avatar};
      }
    }
    if (playerProfile) window.dispatchEvent(new CustomEvent('outpost:toy-profile',{detail:playerProfile}));
  } catch {
    // The platform may decline profile access while the game save remains available.
  } finally {
    profileRequest=undefined;
  }
}

async function start({guestMode=false,automatic=false}={}) {
  const version=++requestVersion;
  connect.disabled=guestMode;
  guest.disabled=guestMode;
  if (!guestMode&&!automatic) connect.disabled=true;
  loginLink.hidden=true;
  status.textContent=guestMode ? '正在开启游客体验…' : '正在读取哔哩哔哩云存档…';
  try {
    const key=guestMode ? (credentialPattern.test(restoredGuest) ? restoredGuest : newCredential()) : await loadSave(!automatic);
    if (version!==requestVersion) return;
    if (!key) {
      status.textContent='使用哔哩哔哩账号保存进度，或先以游客身份体验。';
      return;
    }
    status.textContent='正在连接游戏服务器…';
    const sessionOptions={method:'POST'};
    if (!guestMode&&session?.guestMode) {
      sessionOptions.headers={'Content-Type':'application/json'};
      sessionOptions.body=JSON.stringify({guestKey:session.key});
    }
    const response=await request('/api/toy/session',sessionOptions,{key,guestMode});
    if (version!==requestVersion) return;
    const sessionResult=await response.json().catch(()=>null);
    if (!response.ok) {
      if (sessionResult?.code==='PLAYER_BANNED'&&sessionResult.ban) {
        const {showBan}=await import('./account.js');
        showBan(sessionResult.ban);
      }
      throw new Error(sessionResult?.error ?? '游戏服务器未接受连接，请稍后重试。');
    }
    if (appStarted) {
      try {sessionStorage.removeItem(guestStorage);} catch {}
      location.reload();
      return;
    }
    session={key,guestMode};
    if (guestMode) {
      restoredGuest=key;
      try {sessionStorage.setItem(guestStorage,key);} catch {}
    }
    await import('./lobby.js');
    appStarted=true;
    gate.hidden=true;
    // 首次进入时账户还没有官方昵称或头像，自动请求一次，避免左上角一直显示「B 站玩家」。
    if (sessionResult?.profileNeeded) void showToyProfile();
  } catch (error) {
    if (version!==requestVersion) return;
    const needsLogin=error?.type==='not_logged_in';
    loginLink.hidden=!needsLogin;
    status.textContent=needsLogin
      ? '请先登录哔哩哔哩，再返回这里继续。你也可以先以游客身份体验。'
      : error instanceof Error ? error.message : '云存档读取失败，请重试。';
  } finally {
    if (version===requestVersion) {
      connect.disabled=false;
      guest.disabled=false;
    }
  }
}

connect.addEventListener('click',()=>void start());
guest.addEventListener('click',()=>{
  if (appStarted) gate.hidden=true;
  else void start({guestMode:true});
});
window.addEventListener('outpost:toy-sign-in',()=>{
  gate.hidden=false;
  void start();
});
window.addEventListener('outpost:toy-profile-request',()=>void showToyProfile());
await lobbyResources;
gate.hidden=false;
finishGameLoading();
void start({guestMode:credentialPattern.test(restoredGuest),automatic:true});
