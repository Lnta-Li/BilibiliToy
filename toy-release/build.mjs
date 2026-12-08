import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { imageExtension, levelImages, lobbyImages } from '../game-images.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = resolve(process.argv[2] || 'dist/toy');
const backend = new URL(process.env.TOY_API_ORIGIN || 'https://df.lnta.online');
if (backend.protocol !== 'https:' && backend.hostname !== '127.0.0.1') {
  throw Error('Toy API must use HTTPS outside local testing.');
}
const clientFiles = [
  'index.html', 'lobby.css', 'operators.css', 'inventory.css', 'market.css', 'mobile.css', 'strategy.css',
  'site-interactions.js', 'lobby.js', 'operators.js', 'inventory.js', 'inventory-model.js',
  'market-ui.js', 'account.css', 'account.js', 'mail.css', 'mail.js', 'reward-dialog.js', 'toast.js', 'item-menu.js',
  'vendor', 'raid-motion.js', 'raid-transport.js', 'raid-scene.js', 'raid-scene-3d.js', 'outpost-level.js', 'raid.js', 'raid.css', 'dam-navigation.js', 'dam-map.json', 'game-assets.js', 'game-loading.js', 'game-loading.css', 'fonts'
];

const publicRoot = resolve(root, 'public');
const localImages = new Set();
for (const directory of ['media', 'icons', 'safebox', 'slot-placeholder']) {
  const entries = await readdir(resolve(publicRoot, directory), {recursive:true, withFileTypes:true});
  for (const entry of entries) {
    if (entry.isFile() && imageExtension.test(entry.name)) {
      localImages.add(relative(publicRoot, resolve(entry.parentPath, entry.name)).replaceAll('\\', '/'));
    }
  }
}
async function fetchAsset(path) {
  const response = await fetch(new URL(path, backend), {redirect:'error', signal:AbortSignal.timeout(20000)});
  if (!response.ok) throw new Error('Snapshot source returned HTTP ' + response.status + ': ' + path);
  return response;
}
const snapshot = await (await fetchAsset('/game-images.json?package=1')).json();
const normalize = path => path.replace(/^\//, '');
const lobbyBackground = normalize(snapshot.lobbyBackground);
const roster = Object.values(snapshot.operators).map(({avatar, background}) => ({
  avatar:normalize(avatar), background:normalize(background)
}));
const imageSlots = {lobbyBackground};
for (const [id, {avatar, background}] of Object.entries(snapshot.operators)) {
  imageSlots['operator:avatar:' + id] = normalize(avatar);
  imageSlots['operator:background:' + id] = normalize(background);
}
for (const [id, image] of Object.entries(snapshot.items)) imageSlots['item:' + id] = normalize(image);
const managed = new Set(Object.values(imageSlots));
const imageGroups = {lobby:lobbyImages([...localImages], {lobbyBackground, roster}), ...levelImages([...localImages])};
const images = [...new Set([...localImages, ...managed, ...imageGroups.lobby])].sort();
const imageFiles = {};
const written = new Set();
const backgroundVersion = /^media\/current-lobby-background\?v=[a-f0-9-]{36}$/;
const uploadedImage = /^media\/(?:operators\/uploads\/|items\/)([a-f0-9]{64})\.(jpg|png|webp)$/;
const extensions = {'image/png':'.png', 'image/jpeg':'.jpg', 'image/webp':'.webp'};
await mkdir(resolve(output, 'game-images'), {recursive:true});
for (const path of images) {
  let bytes;
  let extension = path.match(imageExtension)?.[0]?.toLowerCase();
  const upload = uploadedImage.exec(path);
  // 运营上传取指定后台的快照，提交中的静态美术取本地版本。
  if (backgroundVersion.test(path) || (upload && managed.has(path))) {
    const response = await fetchAsset('/' + path);
    extension = extensions[response.headers.get('Content-Type')];
    if (!extension) throw new Error('Invalid uploaded image type: ' + path);
    bytes = Buffer.from(await response.arrayBuffer());
  } else if (localImages.has(path)) {
    bytes = await readFile(resolve(publicRoot, path));
  } else {
    throw new Error('Image missing from the release source: ' + path);
  }
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (upload && upload[1] !== digest) throw new Error('Uploaded image changed during packaging: ' + path);
  const file = 'game-images/' + digest + extension;
  if (!written.has(file)) {
    await writeFile(resolve(output, file), bytes);
    written.add(file);
  }
  imageFiles[path] = file;
}

for (const file of clientFiles) {
  const target = resolve(output, file);
  await mkdir(dirname(target), {recursive: true});
  await cp(resolve(root, 'public', file), target, {recursive: true});
}
const gate = `<section id="toy-connect" class="toy-entry" aria-labelledby="toy-entry-title" hidden>
  <div class="toy-entry-panel">
    <div class="toy-entry-identity">
      <span class="account-entry-mark" aria-hidden="true"></span>
      <h1 id="toy-entry-title">洲洲模拟器</h1>
    </div>
    <div class="toy-entry-options">
      <p role="status" aria-live="polite">正在检查云存档…</p>
      <div class="account-actions">
        <button type="button" class="primary" id="toy-login">使用哔哩哔哩账号</button>
        <button type="button" id="toy-guest">游客体验</button>
      </div>
      <a id="toy-login-link" href="https://www.bilibili.com/" target="_blank" rel="noopener" hidden>前往哔哩哔哩登录</a>
    </div>
  </div>
</section>`;
const entry = resolve(output, 'index.html');
let html = await readFile(entry, 'utf8');
html = html.replace('<script type="module" src="lobby.js"></script>',
  '<script defer src="https://s1.hdslb.com/bfs/seed/toy/app/sdk/toy-sdk.js"></script>\n<script type="module" src="./toy-runtime.js"></script>')
  .replace('<body>', '<body>\n' + gate)
  .replaceAll('href="/operators"', 'href="#operators"')
  .replaceAll('href="/#', 'href="#')
  .replaceAll('href="/"', 'href="#"')
  .replace('</body>', '<script type="module" async src="./game-loading.js"></script>\n</body>')
  .replace(/src="\/(site-interactions\.js|icons\/[^"]+)"/g, 'src="./$1"');
await writeFile(entry, html);

for (const file of ['lobby.js', 'inventory.js', 'market-ui.js', 'operators.js', 'mail.js', 'raid.js']) {
  const path = resolve(output, file);
  let js = await readFile(path, 'utf8');
  js = "import { toyFetch } from './toy-runtime.js';\n" + js.replace(/\bfetch\(/g, 'toyFetch(');
  if (file === 'lobby.js') {
    js = js.replace("next === 'operators' ? '/operators' : next === 'lobby' ? '/' : '/#'+next", "next === 'lobby' ? '#' : '#'+next")
      .replace("location.pathname === '/operators'", "section === 'operators'")
      .replace(",['debug','Debug','测试']", '')
      .replace("notify(error.message,{error:true});", "throw error;");
  }
  await writeFile(path, js);
}
await cp(resolve(root, 'toy-release/runtime.js'), resolve(output, 'toy-runtime.js'));
await writeFile(resolve(output, 'toy-config.js'), 'export const apiOrigin = ' + JSON.stringify(backend.origin) + ';\n');
await writeFile(resolve(output, 'game-asset-config.js'), Object.entries({imageFiles, imageGroups, imageSlots})
  .map(([name, value]) => 'export const ' + name + ' = ' + JSON.stringify(value) + ';\n').join(''));
