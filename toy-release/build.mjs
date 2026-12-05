import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = resolve(process.argv[2] || 'dist/toy');
const backend = new URL(process.env.TOY_API_ORIGIN || 'https://df.lnta.online');
if (backend.protocol !== 'https:' && backend.hostname !== '127.0.0.1') {
  throw Error('Toy API must use HTTPS outside local testing.');
}
const clientFiles = [
  'index.html', 'lobby.css', 'operators.css', 'inventory.css', 'market.css', 'mobile.css', 'strategy.css',
  'site-interactions.js', 'lobby.js', 'operators.js', 'inventory.js', 'inventory-model.js',
  'market-ui.js', 'toast.js', 'item-menu.js', 'media/lobby-background.jpg',
  'media/default-avatar.svg', 'media/outpost.jpg', 'media/strategy', 'fonts', 'icons', 'safebox', 'slot-placeholder'
];

for (const file of clientFiles) {
  const target = resolve(output, file);
  await mkdir(dirname(target), {recursive: true});
  await cp(resolve(root, 'public', file), target, {recursive: true});
}
const gate = `<section id="toy-connect" style="position:fixed;inset:0;z-index:100000;background:#081611;color:white;text-align:center;padding:12vh 24px">
  <h1>前哨配装模拟器</h1>
  <p role="status" aria-live="polite">正在连接哔哩哔哩…</p>
  <button type="button">重新连接</button>
</section>`;
const entry = resolve(output, 'index.html');
let html = await readFile(entry, 'utf8');
html = html.replace('<script type="module" src="lobby.js"></script>',
  '<script src="https://s1.hdslb.com/bfs/seed/toy/app/sdk/toy-sdk.js"></script>\n<script type="module" src="./toy-runtime.js"></script>')
  .replace('<body>', '<body>\n' + gate)
  .replaceAll('href="/operators"', 'href="#operators"')
  .replaceAll('href="/#', 'href="#')
  .replaceAll('href="/"', 'href="#"')
  .replace(/src="\/(site-interactions\.js|icons\/[^"]+)"/g, 'src="./$1"');
await writeFile(entry, html);

for (const file of ['lobby.js', 'inventory.js', 'market-ui.js', 'operators.js']) {
  const path = resolve(output, file);
  let js = await readFile(path, 'utf8');
  js = "import { toyAsset, toyFetch } from './toy-runtime.js';\n" + js
    .replace(/\bfetch\(/g, 'toyFetch(')
    .replace(/([\x27"(])\/(icons|safebox|slot-placeholder)\//g, '$1./$2/')
    .replace(/'\/'\s*\+\s*((?:item|definition)\.image)/g, 'toyAsset($1)')
    .replace(/'(\/media\/items\/reference\/)'\+fallback\+'\.webp'/g, "toyAsset('$1'+fallback+'.webp')")
    .replace(/(\.src\s*=\s*)(operator\.avatar|map\.image)/g, '$1toyAsset($2)')
    .replace('preload.src = operator.background', 'preload.src = toyAsset(operator.background)')
    .replace('JSON.stringify(appearance.lobbyBackground)', 'JSON.stringify(toyAsset(appearance.lobbyBackground))');
  if (file === 'lobby.js') {
    js = js.replace("next === 'operators' ? '/operators' : next === 'lobby' ? '/' : '/#'+next", "next === 'lobby' ? '#' : '#'+next")
      .replace("location.pathname === '/operators'", "section === 'operators'")
      .replace(",['debug','Debug','测试']", '')
      .replace("notify('大厅加载失败，请刷新');", "throw new Error('大厅加载失败，请刷新页面重试。');");
  }
  await writeFile(path, js);
}
await cp(resolve(root, 'toy-release/runtime.js'), resolve(output, 'toy-runtime.js'));
await writeFile(resolve(output, 'toy-config.js'), 'export const apiOrigin = ' + JSON.stringify(backend.origin) + ';\n');
