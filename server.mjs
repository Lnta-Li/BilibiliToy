import {createRaidStreams} from './raid-stream.mjs';
import {createRaids} from './raids.mjs';
import { createServer } from 'node:http';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { stat, open } from 'node:fs/promises';
import { levelImages, lobbyImages } from './game-images.mjs';
import { createAppearanceSettings } from './appearance.mjs';
import { createOperators, roles } from './operators.mjs';
import { operatorAsset, uploadOperatorImage, uploadMediaImage } from './operator-images.mjs';
import { createInventory, itemAsset } from './inventory.mjs';
import { createAccounts } from './accounts.mjs';
import { createWebsiteAuth, sessionSeconds } from './website-auth.mjs';
import { defaultSecureAutoValue, hasValidSecureValue, isWarehouseSort } from './public/inventory-model.js';

const resolvePublic = name => new URL('./public/' + name, import.meta.url);
const catalog = JSON.parse(readFileSync(resolvePublic('catalog.json'), 'utf8'));
const db = new DatabaseSync(process.env.TOY_DB || fileURLToPath(new URL('./lobby.sqlite', import.meta.url)));
db.exec('PRAGMA busy_timeout=2000');
// WAL 模式：进程被强杀后不会留下阻塞启动的 hot journal，读写不互斥。
// 2026-12-07 多次「重启失败但服务随后自己起来」都是 delete 模式的回滚日志恢复拖慢了启动。
db.exec('PRAGMA journal_mode=WAL');
const appearance = createAppearanceSettings(db);
const operators = createOperators(db);
const inventory = createInventory(db,{startingCoins:catalog.profile.coins});
db.exec('CREATE TABLE IF NOT EXISTS visitors (id TEXT PRIMARY KEY, state TEXT NOT NULL)');
const find = db.prepare('SELECT state FROM visitors WHERE id = ?');
const save = db.prepare('INSERT INTO visitors VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET state = excluded.state');
const raids=createRaids(db,inventory,JSON.parse(readFileSync(resolvePublic('dam-map.json'),'utf8')));
const raidStreams=createRaidStreams(raids);
setInterval(()=>{try{raids.tick();raidStreams.flush()}catch(error){console.error('Raid tick:',error)}},250).unref();
const accounts = createAccounts(db,inventory);
const websiteAuth = createWebsiteAuth(db,accounts);
const defaults = { map: catalog.maps[0].id, operator: 'red-wolf', pack: catalog.packs[0].id, squad: false, motion: true, secureAutoValue:defaultSecureAutoValue };
const assets = new Map([
  ...['game-assets.js', 'game-asset-config.js', 'game-loading.js'].map(name => ['/' + name, [name, 'text/javascript; charset=utf-8']]),
  ['/game-loading.css', ['game-loading.css', 'text/css; charset=utf-8']],
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/operators', ['index.html', 'text/html; charset=utf-8']],
  ['/operators.css', ['operators.css', 'text/css; charset=utf-8']],
  ['/operators.js', ['operators.js', 'text/javascript; charset=utf-8']],
  ['/inventory-model.js', ['inventory-model.js', 'text/javascript; charset=utf-8']],
  ['/inventory.js', ['inventory.js', 'text/javascript; charset=utf-8']],
  ['/inventory.css', ['inventory.css', 'text/css; charset=utf-8']],
  ['/market-ui.js', ['market-ui.js', 'text/javascript; charset=utf-8']],
  ['/market.css', ['market.css', 'text/css; charset=utf-8']],
  ['/mobile.css', ['mobile.css', 'text/css; charset=utf-8']],
  ['/toast.js', ['toast.js', 'text/javascript; charset=utf-8']],
  ['/item-menu.js', ['item-menu.js', 'text/javascript; charset=utf-8']],
  ['/admin/items', ['admin-items.html', 'text/html; charset=utf-8']],
  ['/admin/users', ['admin-users.html', 'text/html; charset=utf-8']],
  ['/admin-users.js', ['admin-users.js', 'text/javascript; charset=utf-8']],
  ['/admin/inventory-spacing', ['inventory-spacing.html', 'text/html; charset=utf-8']],
  ['/admin-items.js', ['admin-items.js', 'text/javascript; charset=utf-8']],
  ['/container-designer.js', ['container-designer.js', 'text/javascript; charset=utf-8']],
  ['/admin/operators', ['admin-operators.html', 'text/html; charset=utf-8']],
  ['/admin-operators.js', ['admin-operators.js', 'text/javascript; charset=utf-8']],
  ['/admin', ['admin.html', 'text/html; charset=utf-8']],
  ['/admin.css', ['admin.css', 'text/css; charset=utf-8']],
  ['/admin.js', ['admin.js', 'text/javascript; charset=utf-8']],
  ['/color-picker.js', ['color-picker.js', 'text/javascript; charset=utf-8']],
  ['/lobby.js', ['lobby.js', 'text/javascript; charset=utf-8']],
  ['/site-interactions.js', ['site-interactions.js', 'text/javascript; charset=utf-8']],
  ['/admin-toast.js', ['admin-toast.js', 'text/javascript; charset=utf-8']],
  ['/lobby.css', ['lobby.css', 'text/css; charset=utf-8']],
  ['/mail.css', ['mail.css', 'text/css; charset=utf-8']],
  ['/mail.js', ['mail.js', 'text/javascript; charset=utf-8']],
  ['/account.js', ['account.js', 'text/javascript; charset=utf-8']],
  ['/account.css', ['account.css', 'text/css; charset=utf-8']],
  ['/reward-dialog.js', ['reward-dialog.js', 'text/javascript; charset=utf-8']],
  ['/strategy.css', ['strategy.css', 'text/css; charset=utf-8']],
  ['/media/strategy/terrain-board.jpg', ['media/strategy/terrain-board.jpg', 'image/jpeg']],
  ['/media/strategy/pins/inlet.png', ['media/strategy/pins/inlet.png', 'image/png']],
  ['/media/strategy/pins/ridge.png', ['media/strategy/pins/ridge.png', 'image/png']],
  ['/media/strategy/pins/works.png', ['media/strategy/pins/works.png', 'image/png']],
  ['/media/strategy/pins/prison.png', ['media/strategy/pins/prison.png', 'image/png']],
  ['/media/strategy/pins/valley.png', ['media/strategy/pins/valley.png', 'image/png']],
  ['/media/strategy/pins/az3.png', ['media/strategy/pins/az3.png', 'image/png']],
  ['/media/outpost.jpg', ['media/outpost.jpg', 'image/jpeg']],
  ['/media/lobby-background.jpg', ['media/lobby-background.jpg', 'image/jpeg']],
  ['/media/default-avatar.svg', ['media/default-avatar.svg', 'image/svg+xml']],
  ['/media/guest-avatar-1.png', ['media/guest-avatar-1.png', 'image/png']],
  ['/media/guest-avatar-2.png', ['media/guest-avatar-2.png', 'image/png']],
  ['/media/background.mp4', ['media/background.mp4', 'video/mp4']],
  ['/fonts/tactical.woff2', ['fonts/tactical.woff2', 'font/woff2']],
  ['/icons/quality/q1.png', ['icons/quality/q1.png', 'image/png']],
  ['/icons/quality/q2.png', ['icons/quality/q2.png', 'image/png']],
  ['/icons/quality/q3.png', ['icons/quality/q3.png', 'image/png']],
  ['/icons/quality/q4.png', ['icons/quality/q4.png', 'image/png']],
  ['/icons/quality/q5.png', ['icons/quality/q5.png', 'image/png']],
  ['/icons/quality/q6.png', ['icons/quality/q6.png', 'image/png']],
  ['/icons/quality/q7.png', ['icons/quality/q7.png', 'image/png']],
  ['/icons/quality/dazzling_bg.webp', ['icons/quality/dazzling_bg.webp', 'image/webp']],
  ['/icons/quality/dazzling_frame.webp', ['icons/quality/dazzling_frame.webp', 'image/webp']],
  ['/icons/gold-icon.png', ['icons/gold-icon.png', 'image/png']],
  ['/slot-placeholder/helmet.png', ['slot-placeholder/helmet.png', 'image/png']],
  ['/slot-placeholder/armor.png', ['slot-placeholder/armor.png', 'image/png']],
  ['/slot-placeholder/chest.png', ['slot-placeholder/chest.png', 'image/png']],
  ['/slot-placeholder/bag.png', ['slot-placeholder/bag.png', 'image/png']],
  ['/slot-placeholder/pistol.png', ['slot-placeholder/pistol.png', 'image/png']],
  ['/slot-placeholder/weapon.png', ['slot-placeholder/weapon.png', 'image/png']],
  ['/safebox/1x2.png', ['safebox/1x2.png', 'image/png']],
  ['/safebox/2x2.png', ['safebox/2x2.png', 'image/png']],
  ['/safebox/2x3.png', ['safebox/2x3.png', 'image/png']],
  ['/safebox/3x3.png', ['safebox/3x3.png', 'image/png']]
]);
for (const map of catalog.maps) assets.set('/' + map.image, [map.image, 'image/jpeg']);
const imageTypes = {avif:'image/avif',gif:'image/gif',ico:'image/x-icon',jpeg:'image/jpeg',jpg:'image/jpeg',png:'image/png',svg:'image/svg+xml',webp:'image/webp'};
const levels = levelImages(readdirSync(resolvePublic('media'), {recursive:true}).map(path => 'media/' + path.replaceAll('\\', '/')));
for (const images of Object.values(levels)) {
  for (const path of images) assets.set('/' + path, [path, imageTypes[path.split('.').at(-1).toLowerCase()]]);
}
for (const [route,file,type] of [
 ['/admin/maps','dam-map.html','text/html; charset=utf-8'],
 ['/dam-map.js','dam-map.js','text/javascript; charset=utf-8'],
 ['/dam-navigation.js','dam-navigation.js','text/javascript; charset=utf-8'],
 ['/dam-map.css','dam-map.css','text/css; charset=utf-8'],
 ['/dam-map.json','dam-map.json','application/json; charset=utf-8']
]) assets.set(route,[file,type]);
for(const file of ['raid.js','raid.css','raid-motion.js','raid-transport.js','raid-scene.js','raid-scene-3d.js','outpost-level.js']) assets.set('/'+file,[file,file.endsWith('.js')?'text/javascript; charset=utf-8':'text/css; charset=utf-8']);
assets.set('/vendor/babylon/babylon.js',['vendor/babylon/babylon.js','text/javascript; charset=utf-8']);
assets.set('/vendor/phaser/phaser-3.90.0.min.js',['vendor/phaser/phaser-3.90.0.min.js','text/javascript; charset=utf-8']);
const player = 'https://player.bilibili.com/player.html?bvid=BV1sKxQ6nEiL&page=1&autoplay=1&muted=1&danmaku=0&controls=0&loop=1&high_quality=1';
const port = Number(process.env.PORT || 8094);
const host = process.env.HOST || '127.0.0.1';
const toyOrigins = new Set((process.env.TOY_ORIGINS || '').split(',').map(origin => origin.trim()).filter(Boolean));
const toyRoutes = new Map([
 ['/api/toy/raid/stream',['GET']], ['/api/toy/raid',['GET','POST']], ['/api/toy/raid/bag',['GET','PATCH']],
  ['/api/toy/session', ['POST']],
  ['/api/toy/lobby', ['GET', 'PATCH']],
  ['/api/toy/inventory', ['GET', 'PATCH']],
  ['/api/toy/mail', ['GET', 'PATCH']],
  ['/api/toy/activity', ['POST']],
  ['/api/toy/profile', ['PATCH']],
  ['/api/toy/market', ['GET']]
]);
const json = (res, status, body) => {
  res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
  res.end(JSON.stringify(body));
};
const adminSettingsPath = '/api/admin/settings/appearance';
const adminHosts = new Set(['127.0.0.1', 'localhost', '[::1]'].map(name => name + ':' + port));
const loopbackAddresses = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
// 游客凭据以前是会话 Cookie，浏览器一关就丢，回访即新建游客。改为 30 天持久化，
// 与官网登录会话一致；注册时仍会显式清除，游客进度随账号升级。
const guestCookieSeconds = 30 * 24 * 60 * 60;
const guestCleanupMs = Math.max(0, Number(process.env.GUEST_CLEANUP_MINUTES ?? 15)) * 60 * 1000;

function isLocalAdmin(req) {
  if (!loopbackAddresses.has(req.socket.remoteAddress)) return false;
  if (adminHosts.has(req.headers.host?.toLowerCase())) return true;
  // 公网后台由 Caddy 的 Basic Auth 保护后再反代，并注入 X-Toy-Admin: 1。
  // Node 只监听回环，外部无法直连伪造该头；Caddy 的 header_up 会覆盖客户端传值。
  return req.headers['x-toy-admin'] === '1';
}

// 后台写操作：只校验同源，允许 Caddy 反代后的 https 公网来源。
function isLocalWrite(req) {
  return isSameOriginWrite(req);
}
function isSameOriginWrite(req) {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

function assertActive(id) {
  const ban=accounts.banInfo(id);
  if (ban) throw Object.assign(new Error('该账户已封禁。'),{code:'PLAYER_BANNED',ban});
}

function assertToyGuest(id) {
  if (accounts.identity(id).kind!=='guest') {
    throw Object.assign(new Error('该游客存档已继承，请使用哔哩哔哩账号进入。'),{code:'TOY_GUEST_UPGRADED'});
  }
}

function gameCookie(req,name) {
  return req.headers.cookie?.split(';').map(part=>part.trim()).find(part=>part.startsWith(name+'='))?.slice(name.length+1);
}

function sessionToken(req) {
  const token=gameCookie(req,'outpost_session');
  return /^[a-f0-9]{64}$/.test(token ?? '') ? token : undefined;
}

function webGuest(req) {
  const token=gameCookie(req,'toy_guest');
  if (!/^[a-f0-9-]{36}$/.test(token ?? '')) return;
  const row=find.get(token);
  if (row&&accounts.identity(token).kind==='guest') return {id:token,state:JSON.parse(row.state)};
}

function requestIp(req) {
  const forwarded=loopbackAddresses.has(req.socket.remoteAddress) ? req.headers['x-forwarded-for']?.split(',').at(-1)?.trim() : '';
  return forwarded || req.socket.remoteAddress || 'unknown';
}

function cookie(req,name,value,maxAge) {
  const secure=req.socket.encrypted||req.headers['x-forwarded-proto']==='https';
  return name+'='+value+'; HttpOnly; SameSite=Lax; Path=/'+(maxAge===undefined ? '' : '; Max-Age='+maxAge)+(secure ? '; Secure' : '');
}

function guestLog(req,id) {
  const ua=(req.headers['user-agent'] ?? '').slice(0,90);
  const referer=(req.headers.referer ?? req.headers.origin ?? '').slice(0,90);
  console.log(`[guest] ${new Date().toISOString()} created ${id.slice(0,8)} ip=${requestIp(req)} ua=${ua} ref=${referer}`);
}

function visitorFor(req,res,create=true) {
  if (req.toyVisitor) {
    if (!find.get(req.toyVisitor.id)) {
      throw Object.assign(new Error('游戏存档会话已失效，请刷新后重新进入。'),{code:'TOY_SESSION_EXPIRED'});
    }
    assertActive(req.toyVisitor.id);
    if (req.toyGuest) assertToyGuest(req.toyVisitor.id);
    return req.toyVisitor;
  }
  const registered=websiteAuth.visitor(sessionToken(req));
  if (registered) {
    assertActive(registered);
    return {id:registered,state:JSON.parse(find.get(registered).state)};
  }
  const guest=webGuest(req);
  if (guest) {
    assertActive(guest.id);
    return guest;
  }
  // 只有大厅入口负责建档，其余接口在没有访客凭据时直接拒绝，
  // 避免首屏并发请求各自新建一份无人使用的游客记录。
  if (!create) throw Object.assign(new Error('游戏会话尚未建立，请刷新后重试。'),{code:'SESSION_MISSING'});
  // 无凭据的新访客建游客档案：先按 IP 限流，防止脚本、爬虫和批量预览
  // 每次新上下文都灌一条账号；再发 30 天的游客凭据，让同一浏览器复用同一游客。
  // 回环地址（本机联调）不限流，避免打断正常的浏览器测试；线上经 Caddy 反代后拿到真实 IP 才计数。
  const clientIp=requestIp(req);
  if (!loopbackAddresses.has(clientIp) && !websiteAuth.permitGuest(clientIp)) {
    console.log(`[guest] ${new Date().toISOString()} rejected by limit ip=${clientIp} ua=${(req.headers['user-agent'] ?? '').slice(0,90)}`);
    throw Object.assign(new Error('创建游客会话过于频繁，请稍后重试。'),{code:'GUEST_LIMIT'});
  }
  const id = randomUUID();
  accounts.register(id,()=>save.run(id,JSON.stringify(defaults)));
  res.setHeader('Set-Cookie',cookie(req,'toy_guest',id,guestCookieSeconds));
  guestLog(req,id);
  return {id,state:defaults};
}

async function readJson(req,limit) {
  if (req.headers['content-type']?.split(';')[0]!=='application/json') return {status:415,error:'请求格式不受支持。'};
  const chunks=[];
  let size=0;
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    size+=chunk.length;
    if (size>limit) {
      req.resume();
      return {status:413,error:'请求内容过长。'};
    }
    chunks.push(chunk);
  }
  try {return {value:JSON.parse(Buffer.concat(chunks))};}
  catch {return {status:400,error:'JSON 格式无效。'};}
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/toy/')) {
      const methods = toyRoutes.get(url.pathname);
      const origin = req.headers.origin;
      if (!methods || !toyOrigins.has(origin)) return json(res,403,{error:'Toy 请求来源或路径无效。'});
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
        res.setHeader('Access-Control-Allow-Methods', methods.join(', '));
        return res.writeHead(204).end();
      }
      if (!methods.includes(req.method)) return json(res,405,{error:'请求方法不受支持。'});
      const credentials = /^(Bearer|Guest) ([a-f0-9]{64})$/.exec(req.headers.authorization || '');
      if (!credentials) return json(res,401,{error:'请先读取 Toy 云存档或进入游客模式。'});
      const guest=credentials[1]==='Guest';
      const digest=createHash('sha256').update(credentials[2]).digest('hex');
      const credentialId=(guest ? 'toy:guest:' : 'toy:')+digest;
      const opening=url.pathname==='/api/toy/session';
      let priorGuestId;
      if (opening && !guest && req.headers['content-type']!==undefined) {
        const body=await readJson(req,512);
        if (body.error) return json(res,body.status,{error:body.error});
        const key=body.value?.guestKey;
        if (typeof key!=='string'||!/^[a-f0-9]{64}$/.test(key)) return json(res,400,{error:'游客存档凭据无效。'});
        priorGuestId='toy:guest:'+createHash('sha256').update(key).digest('hex');
      }
      const id=guest ? credentialId : accounts.toyVisitor(credentialId);
      const row = find.get(id);
      assertActive(id);
      if (row && guest) assertToyGuest(id);
      if (opening) {
        if (!row) {
          if (!websiteAuth.permitToy(requestIp(req),guest)) return json(res,429,{error:'当前会话创建次数过多，请稍后重试。'});
          if (priorGuestId) {
            const {status,...result}=accounts.upgradeToyGuest(credentialId,priorGuestId);
            return json(res,status,{...result,profileNeeded:true});
          }
          accounts.register(id,()=>save.run(id,JSON.stringify(defaults)),guest ? 'guest' : 'registered');
        }
        accounts.markArrival(id);
        return json(res,200,{ready:true,guestInherited:!guest&&id!==credentialId,
          profileNeeded:!guest&&accounts.needsProfile(id)});
      }
      if (!row) return json(res,401,{error:'Toy 存档会话尚未建立。'});
      req.toyVisitor = {id,state:JSON.parse(row.state)};
      req.toyGuest=guest;
      url.pathname = url.pathname.replace('/api/toy/', '/api/');
    }
    const {pathname:path}=url;
    const adminRoute = path === '/admin' || path.startsWith('/admin/') || path.startsWith('/api/admin/');
    if (adminRoute && !isLocalAdmin(req)) return json(res, 403, {error:'后台仅可通过密码保护的网关访问。'});
    const authRoute=/^\/api\/auth\/(register|login|logout)$/.exec(path);
    if (authRoute) {
      if (req.method!=='POST') return json(res,405,{error:'请求方法不受支持。'});
      if (!isSameOriginWrite(req)) return json(res,403,{error:'请从官网操作。'});
      const body=await readJson(req,4096);
      if (body.error) return json(res,body.status,{error:body.error});
      const previous=sessionToken(req);
      const action=authRoute[1];
      if (action==='logout') {
        websiteAuth.logout(previous);
        res.setHeader('Set-Cookie',cookie(req,'outpost_session','',0));
        return json(res,200,{ok:true});
      }
      if (action==='register'&&websiteAuth.visitor(previous)) return json(res,409,{error:'请退出当前账户后再注册。'});
      const guest=action==='register' ? webGuest(req) : undefined;
      if (guest) assertActive(guest.id);
      const visitor=guest?.id ?? randomUUID();
      const {status,token,error,code,ban}=await websiteAuth.authenticate(action,body.value,{
        visitor,previous,ip:requestIp(req),createVisitor:()=>save.run(visitor,JSON.stringify(defaults))
      });
      if (token) {
        const issued=[cookie(req,'outpost_session',token,sessionSeconds)];
        // 注册会把游客档案升级成正式账户，原游客凭据随之失效；
        // 登录则保留游客凭据，退出后回到登录前那位游客，避免每次退出都新建空游客。
        if (action==='register') issued.push(cookie(req,'toy_guest','',0));
        res.setHeader('Set-Cookie',issued);
      }
      return json(res,status,error ? {error,code,ban} : {ok:true});
    }
    if (path==='/api/admin/users/settings') {
      if (req.method==='GET') return json(res,200,{guestNotice:accounts.guestNotice()});
      if (req.method!=='PUT') return json(res,405,{error:'请求方法不受支持。'});
      if (!isLocalWrite(req)) return json(res,403,{error:'请从后台进行操作。'});
      const body=await readJson(req,4096);
      if (body.error) return json(res,body.status,{error:body.error});
      const {status,...result}=accounts.saveGuestNotice(body.value);
      return json(res,status,result);
    }
    if (path==='/api/admin/users' && req.method==='GET') {
      const {status,...result}=accounts.list(url.searchParams.get('channel') ?? 'website',
        Number(url.searchParams.get('page') ?? 1),(url.searchParams.get('search') ?? '').trim().toLowerCase());
      return json(res,status,result);
    }
    const mailTemplateRoute=/^\/api\/admin\/users\/mail-templates\/(starter-gear|welcome)$/.exec(path);
    if (mailTemplateRoute || path==='/api/admin/users/broadcast') {
      const key=mailTemplateRoute?.[1];
      if (key && req.method==='GET') {
        const {status,...result}=accounts.getMailTemplate(key);
        return json(res,status,result);
      }
      if (req.method!==(key ? 'PUT' : 'POST')) return json(res,405,{error:'请求方法不受支持。'});
      if (!isLocalWrite(req)) return json(res,403,{error:'请从后台进行操作。'});
      const body=await readJson(req,32768);
      if (body.error) return json(res,body.status,{error:body.error});
      const {status,...result}=key ? accounts.saveMailTemplate(key,body.value) : accounts.broadcast(body.value);
      return json(res,status,result);
    }
    if (path==='/api/admin/users/batch') {
      if (req.method!=='POST') return json(res,405,{error:'请求方法不受支持。'});
      if (!isLocalWrite(req)) return json(res,403,{error:'请从后台进行操作。'});
      const body=await readJson(req,65536);
      if (body.error) return json(res,body.status,{error:body.error});
      const {status,...result}=accounts.batch(body.value);
      return json(res,status,result);
    }
    if (path==='/api/admin/users/cleanup-guests') {
      if (req.method!=='POST') return json(res,405,{error:'请求方法不受支持。'});
      if (!isLocalWrite(req)) return json(res,403,{error:'请从后台进行操作。'});
      const body=await readJson(req,1024);
      if (body.error) return json(res,body.status,{error:body.error});
      const {status,...result}=accounts.cleanupGuests(defaults,body.value?.confirmed===true);
      return json(res,status,result);
    }
    const accountRoute=/^\/api\/admin\/users\/([a-f0-9]{32})(?:\/(ban|mail))?$/.exec(path);
    if (accountRoute) {
      const [,id,action]=accountRoute;
      if (!action && req.method==='GET') {
        const {status,...result}=accounts.detail(id,visitor=>{
          const state={...defaults,...JSON.parse(find.get(visitor)?.state ?? '{}')};
          return {...state,map:catalog.maps.find(map=>map.id===state.map)?.name ?? state.map,
            operator:operators.list().find(operator=>operator.id===state.operator)?.name ?? state.operator};
        });
        return json(res,status,result);
      }
      if (req.method!==(action==='ban' ? 'PATCH' : action==='mail' ? 'POST' : 'DELETE')) {
        return json(res,405,{error:'请求方法不受支持。'});
      }
      if (!isLocalWrite(req)) return json(res,403,{error:'请从后台进行操作。'});
      const body=await readJson(req,32768);
      if (body.error) return json(res,body.status,{error:body.error});
      const {status,...result}=action==='ban' ? accounts.ban(id,body.value)
        : action==='mail' ? accounts.send(id,body.value) : accounts.remove(id,body.value?.confirmation);
      return json(res,status,result);
    }
    if (path==='/api/admin/item-images' && req.method==='POST') {
      if (!isLocalWrite(req)) return json(res,403,{error:'请从本机后台上传。'});
      const {status,...result}=await uploadMediaImage(req,'media/items/');
      return json(res,status,result);
    }
    if (path==='/api/admin/item-colors') {
      if (req.method==='GET') return json(res,200,inventory.style());
      if (req.method!=='PUT') return json(res,405,{error:'请求方法不受支持。'});
      if (!isLocalWrite(req)) return json(res,403,{error:'请从本机后台保存。'});
      const body=await readJson(req,4096);
      if (body.error) return json(res,body.status,{error:body.error});
      const {status,...result}=inventory.saveColors(body.value);
      return json(res,status,result);
    }
    const itemRoute=/^\/api\/admin\/items(?:\/([a-z0-9-]+))?$/.exec(path);
    if (itemRoute) {
      const id=itemRoute[1];
      if (!id && req.method==='GET') return json(res,200,{items:inventory.definitions()});
      if (id && req.method==='DELETE') {
        if (!isLocalWrite(req)) return json(res,403,{error:'请从本机后台删除。'});
        if (accounts.isTemplateItem(id)) return json(res,409,{error:'该物品用于系统邮件模板，无法删除。'});
        if (accounts.hasPendingItem(id)) return json(res,409,{error:'该物品仍有未领取的邮件附件，无法删除。'});
        const {status,...result}=inventory.remove(id);
        return json(res,status,result);
      }
      const importing=id==='import' && req.method==='POST';
      if (!importing && !(id ? req.method==='PUT' : req.method==='POST')) return json(res,405,{error:'请求方法不受支持。'});
      if (!isLocalWrite(req)) return json(res,403,{error:'请从本机后台保存。'});
      const body=await readJson(req,importing ? 2*1024*1024 : 32768);
      if (body.error) return json(res,body.status,{error:body.error});
      const {status,...result}=importing ? inventory.import(body.value) : inventory.save(body.value,id);
      return json(res,status,result);
    }
    if (path==='/api/market') {
      if (req.method!=='GET') return json(res,405,{error:'请求方法不受支持。'});
      if (url.searchParams.has('mine')) return json(res,200,inventory.marketAccount(visitorFor(req,res,false).id));
      if (!req.toyVisitor) {
        const visitor=websiteAuth.visitor(sessionToken(req)) ?? webGuest(req)?.id;
        if (visitor) assertActive(visitor);
      }
      const {status,...result}=inventory.market(url.searchParams.get('item'));
      return json(res,status,result);
    }
    if (path==='/api/profile' && req.toyVisitor) {
      const body=await readJson(req,4096);
      if (body.error) return json(res,body.status,{error:body.error});
      const {status,...result}=accounts.saveToyProfile(visitorFor(req,res,false).id,body.value);
      return json(res,status,result);
    }
    if (path==='/api/activity' || path==='/api/mail') {
      if (path==='/api/mail' && req.method==='GET') {
        const {status,...result}=accounts.inbox(visitorFor(req,res,false).id,Number(url.searchParams.get('page') ?? 1));
        return json(res,status,result);
      }
      if (req.method!==(path==='/api/activity' ? 'POST' : 'PATCH')) return json(res,405,{error:'请求方法不受支持。'});
      if (!req.toyVisitor && !isSameOriginWrite(req)) return json(res,403,{error:'请从游戏内操作。'});
      const body=await readJson(req,1024);
      if (body.error) return json(res,body.status,{error:body.error});
      const visitor=visitorFor(req,res,false);
      const {status,...result}=path==='/api/activity' ? accounts.activity(visitor.id) : accounts.mailAction(visitor.id,body.value);
      return json(res,status,result);
    }
    if (path==='/api/admin/market-settings') {
      if (req.method==='GET') return json(res,200,inventory.marketSettings());
      if (req.method!=='PUT') return json(res,405,{error:'请求方法不受支持。'});
      if (!isLocalWrite(req)) return json(res,403,{error:'请从本机后台保存。'});
      const body=await readJson(req,4096);
      if (body.error) return json(res,body.status,{error:body.error});
      const {status,...result}=inventory.saveMarketSettings(body.value);
      return json(res,status,result);
    }
    if (path==='/api/admin/item-actions') {
      if (req.method==='GET') return json(res,200,inventory.itemActionSettings());
      if (req.method!=='PUT') return json(res,405,{error:'请求方法不受支持。'});
      if (!isLocalWrite(req)) return json(res,403,{error:'请从本机后台保存。'});
      const body=await readJson(req,8192);
      if (body.error) return json(res,body.status,{error:body.error});
      const {status,...result}=inventory.saveItemActionSettings(body.value);
      return json(res,status,result);
    }
    if (path==='/api/admin/transfer-rules') {
      if (req.method==='GET') return json(res,200,inventory.transferRules());
      if (req.method!=='PUT') return json(res,405,{error:'请求方法不受支持。'});
      if (!isLocalWrite(req)) return json(res,403,{error:'请从本机后台保存。'});
      const body=await readJson(req,8192);
      if (body.error) return json(res,body.status,{error:body.error});
      const {status,...result}=inventory.saveTransferRules(body.value);
      return json(res,status,result);
    }
    if(path==='/api/admin/raid-settings'){
      if(req.method==='GET')return json(res,200,raids.settings());
      if(req.method!=='PUT')return json(res,405,{error:'请求方法不受支持'});
      if(!isLocalWrite(req))return json(res,403,{error:'请从后台操作'});
      const body=await readJson(req,2000000);if(body.error)return json(res,body.status,{error:body.error});
      try{return json(res,200,raids.saveSettings(body.value))}catch(e){return json(res,400,{error:e.message})}
    }
    if(path==='/api/raid/stream'){if(req.method!=='GET')return json(res,405,{error:'请求方法不受支持'});if(!req.toyVisitor&&!isSameOriginWrite(req))return json(res,403,{error:'请从游戏内操作'});const visitor=visitorFor(req,res,false);assertActive(visitor.id);return raidStreams.open(visitor.id,res)}
    if(path==='/api/raid'||path==='/api/raid/bag'){
      const visitor=visitorFor(req,res,false);assertActive(visitor.id);
      if(req.method!=='GET'&&!req.toyVisitor&&!isSameOriginWrite(req))return json(res,403,{error:'请从游戏内操作'});
      let action;
      if(req.method!=='GET'){const body=await readJson(req,4096);if(body.error)return json(res,body.status,{error:body.error});action=body.value}
      try{if(path.endsWith('/bag')){
        if(!['GET','PATCH'].includes(req.method))return json(res,405,{error:'请求方法不受支持'});
        return json(res,200,raids.bag(visitor.id,action));
      }
      if(req.method==='GET')return json(res,200,raids.view(visitor.id));
      if(req.method!=='POST')return json(res,405,{error:'请求方法不受支持'});
      const result=action?.kind==='start'?raids.start(visitor.id,accounts.identity(visitor.id).name,!!visitor.state.squad,action.level==='outpost-3d'?'outpost-3d':visitor.state.map??defaults.map):raids.command(visitor.id,action??{});
      raidStreams.flush();return json(res,200,result);
      }catch(e){if(e.status===409&&path.endsWith('/bag'))return json(res,409,{...raids.bag(visitor.id),error:e.message});return json(res,400,{error:e.message})}
    }
    if (path==='/api/inventory') {
      if (req.method==='GET') return json(res,200,inventory.read(visitorFor(req,res,false).id));
      if (req.method!=='PATCH') return json(res,405,{error:'请求方法不受支持。'});
      if (!req.toyVisitor && req.headers['sec-fetch-site']==='cross-site') return json(res,403,{error:'请从游戏内操作。'});
      const body=await readJson(req,4096);
      if (body.error) return json(res,body.status,{error:body.error});
      const visitor=visitorFor(req,res,false);
      const savedValue=visitor.state.secureAutoValue;
      if (['marketBuy','marketSell','marketCancel'].includes(body.value?.kind)&&accounts.identity(visitor.id).kind==='guest') {
        return json(res,403,{error:'请登录正式账户后参与交易。'});
      }
      const {status,...result}=inventory.act(visitor.id,body.value,{
        secureAutoValue:hasValidSecureValue(savedValue)?savedValue:defaultSecureAutoValue,
        warehouseSort:visitor.state.warehouseSort
      });
      return json(res,status,result);
    }
    if (path === '/admin/') {
      res.writeHead(302, {Location:'/admin'}).end();
      return;
    }
    if (path === adminSettingsPath && req.method === 'GET') return json(res, 200, appearance.read());
    if (path === adminSettingsPath + '/lobby-background' && req.method === 'PUT') {
      if (!isLocalWrite(req)) {
        return json(res, 403, {error:'请从本机后台上传。'});
      }
      return await appearance.upload(req, res, json);
    }
    if (path === adminSettingsPath + '/interface' && req.method === 'PUT') {
      if (!isLocalWrite(req)) return json(res, 403, {error:'请从本机后台保存。'});
      const body = await readJson(req, 4096);
      if (body.error) return json(res, body.status, {error:body.error});
      const {status, ...result} = appearance.saveInterface(body.value);
      return json(res, status, result);
    }
    if (path === '/api/admin/operator-images' && req.method === 'POST') {
      if (!isLocalWrite(req)) return json(res, 403, {error:'请从本机后台上传。'});
      const {status, ...result} = await uploadOperatorImage(req);
      return json(res, status, result);
    }
    const operatorRoute = /^\/api\/admin\/operators(?:\/([a-z0-9-]+))?$/.exec(path);
    if (operatorRoute) {
      const id = operatorRoute[1];
      if (!id && req.method === 'GET') return json(res, 200, {operators:operators.list(), roles});
      if (!(id ? req.method === 'PUT' : req.method === 'POST')) return json(res, 405, {error:'请求方法不受支持'});
      if (!isLocalWrite(req)) return json(res, 403, {error:'请从本机后台保存。'});
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') return json(res, 415, {error:'请求格式不受支持'});
      const chunks = [];
      let size = 0;
      for await (const chunk of req.iterator({destroyOnReturn:false})) {
        size += chunk.length;
        if (size > 32768) {
          req.resume();
          return json(res, 413, {error:'干员资料过长。'});
        }
        chunks.push(chunk);
      }
      let value;
      try { value = JSON.parse(Buffer.concat(chunks)); } catch { return json(res, 400, {error:'请求格式无效'}); }
      const {status, ...result} = operators.save(value, id);
      return json(res, status, result);
    }
    if (path === '/game-images.json' && req.method === 'GET') {
      const lobbyBackground = appearance.read().lobbyBackground;
      const roster = operators.list();
      const groups = {...levels, lobby:lobbyImages([...assets.keys()], {lobbyBackground, roster})};
      if (url.searchParams.get('package') !== '1') return json(res, 200, groups);
      return json(res, 200, {
        groups,
        lobbyBackground,
        operators: Object.fromEntries(roster.map(({id, avatar, background}) => [id, {avatar, background}])),
        items: Object.fromEntries(inventory.definitions().map(({id, image}) => [id, image]))
      });
    }
    if (path === appearance.mediaPath && ['GET','HEAD'].includes(req.method)) return appearance.serve(req, res, json, url.searchParams.get('v'));
    if (path === '/api/lobby') {
      const roster = operators.list();
      if (req.method !== 'GET' && req.method !== 'PATCH') return json(res, 405, {error:'请求方法不受支持'});
      let update;
      if (req.method === 'PATCH') {
        if ((!req.toyVisitor && req.headers['sec-fetch-site'] === 'cross-site') || req.headers['content-type']?.split(';')[0] !== 'application/json') return json(res, 415, {error:'请求格式不受支持'});
        const chunks = [];
        let bytes = 0;
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > 4096) return json(res, 413, {error:'请求过大'});
          chunks.push(chunk);
        }
        try { update = JSON.parse(Buffer.concat(chunks)); } catch { return json(res, 400, {error:'请求格式无效'}); }
        if (!update || Array.isArray(update) || typeof update !== 'object') return json(res, 400, {error:'请求格式无效'});
        const available = {map: catalog.maps, operator: roster, pack: catalog.packs};
        for (const [key,value] of Object.entries(update)) {
          const options = Object.hasOwn(available, key) ? available[key] : null;
          const valid = options ? options.some(item => item.id === value)
            : key==='secureAutoValue' ? hasValidSecureValue(value)
            : key==='warehouseSort' ? isWarehouseSort(value)
            : ['squad','motion'].includes(key) && typeof value === 'boolean';
          if (!valid) return json(res, 400, {error:'大厅设置无效'});
        }
      }
      const visitor=visitorFor(req,res);
      const state = {...defaults,...visitor.state,...update};
      if (!roster.some(item => item.id === state.operator)) state.operator = defaults.operator;
      if (update) save.run(visitor.id,JSON.stringify(state));
      const account=accounts.identity(visitor.id);
      accounts.markArrival(visitor.id);
      return json(res, 200, {catalog:{...catalog, profile:{...catalog.profile,name:account.name,coins:inventory.balance(visitor.id)}, operators:roster},
        account:{...account,guestNotice:accounts.guestNotice()}, state, appearance: appearance.read(),
        background: existsSync(resolvePublic('media/background.mp4')) ? 'media/background.mp4' : player});
    }
    if (!['GET','HEAD'].includes(req.method)) return json(res, 405, {error:'请求方法不受支持'});
    const asset = assets.get(path) ?? operatorAsset(path.slice(1)) ?? itemAsset(path.slice(1));
    if (!asset) return json(res, 404, {error:'没有找到资源'});
    const location = resolvePublic(asset[0]);
    const info = await stat(location);
    const headers = {'Content-Type': asset[1], 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache'};
    if (asset[1].startsWith('image/')) {
      const immutable = /\/[a-f0-9]{64}\./.test(path);
      const etag = '"' + info.size.toString(16) + '-' + info.mtimeMs.toString(16) + '"';
      headers.ETag = etag;
      headers['Cache-Control'] = immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=300';
      if (req.headers['if-none-match'] === etag) return res.writeHead(304, headers).end();
    }
    const range = path.endsWith('.mp4') && req.headers.range;
    let start = 0;
    let end = info.size - 1;
    if (range) {
      const parts = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (parts && parts[1]) {
        start = Number(parts[1]);
        end = parts[2] ? Math.min(end, Number(parts[2])) : end;
      } else if (parts?.[2]) {
        start = Math.max(0, info.size - Number(parts[2]));
      } else {
        start = info.size;
      }
      if (start > end) {
        res.writeHead(416, {'Content-Range': 'bytes */' + info.size}).end();
        return;
      }
      res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + info.size);
    }
    if (path.endsWith('.mp4')) res.setHeader('Accept-Ranges', 'bytes');
    const file = req.method !== 'HEAD' && info.size ? await open(location) : null;
    res.writeHead(range ? 206 : 200, {...headers, 'Content-Length': end - start + 1});
    if (file) {
      const stream = file.createReadStream({start, end});
      stream.on('error', () => res.destroy());
      res.on('close', () => stream.destroy());
      stream.pipe(res);
    } else res.end();
  } catch (error) {
    if (!res.headersSent && error.code==='PLAYER_BANNED') json(res,403,{code:error.code,error:error.message,ban:error.ban});
    else if (!res.headersSent && error.code==='GUEST_LIMIT') json(res,429,{code:error.code,error:error.message});
    else if (!res.headersSent && error.code==='SESSION_MISSING') json(res,401,{code:error.code,error:error.message});
    else if (!res.headersSent && error.code==='TOY_SESSION_EXPIRED') json(res,401,{code:error.code,error:error.message});
    else if (!res.headersSent && error.code==='TOY_GUEST_UPGRADED') json(res,409,{code:error.code,error:error.message});
    else if (!res.headersSent) json(res, error.code === 'ENOENT' ? 404 : 500, {error:'资源暂不可用'});
    else res.destroy();
  }
}).listen(port, host, () => console.log('Lobby ready at http://' + host + ':' + port));

setInterval(()=>{
  try {inventory.marketTick();}
  catch(error) {console.error('Market tick failed:',error.message);}
},1000).unref();

// 定期清掉只有系统首登补给、没有任何真实进度的闲置游客，避免后台越积越多。
// 进程启动 1 分钟后跑一次，之后每 guestCleanupMs 一次；GUEST_CLEANUP_MINUTES=0 可关闭。
if (guestCleanupMs) {
  const sweep=()=>{
    try {
      const {removed}=accounts.cleanupGuests(defaults,true,guestCleanupMs);
      if (removed) console.log(`[guest] ${new Date().toISOString()} swept ${removed} idle guest accounts`);
    } catch (error) {console.error('Guest cleanup failed:',error.message);}
  };
  setTimeout(sweep,60_000).unref();
  setInterval(sweep,guestCleanupMs).unref();
}

