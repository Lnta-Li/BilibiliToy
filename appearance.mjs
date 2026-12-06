import { randomUUID } from 'node:crypto';

const maxBytes = 10 * 1024 * 1024;
const defaultBackground = '/media/lobby-background.jpg';
const currentBackground = '/media/current-lobby-background';
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const uiDefaults = {
  scale: 100,
  emptyCell: {background:'#242424ff', borderColor:'#2e2e30ff', borderWidth:1},
  rosterDockScale: 1.2,
  // 干员卡片宽高：占设计稿（1600×900）的百分比，不随干员数量变化
  rosterCardWidth: 12,
  rosterCardHeight: 12,
  rosterMobileCardWidth: 6,
  rosterMobileCardHeight: 6
};
const hexColor = /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/i;
const rgbaColor = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(?:0|1|0?\.\d+|1\.\d+))?\s*\)$/i;
const isColor = value => {
  if (typeof value !== 'string') return false;
  if (hexColor.test(value)) return true;
  const match = rgbaColor.exec(value);
  return !!match && [match[1],match[2],match[3]].every(part => Number(part) <= 255);
};
const isInteger = (value,min,max) => Number.isInteger(value) && value >= min && value <= max;
// 干员 dock 卡片最大放大倍数：1 为不放大，上限 2 倍，保留两位小数
const isDockScale = value => typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= 2;
const roundDockScale = value => Math.round(value * 100) / 100;
// 干员卡片宽高：占设计稿尺寸的百分比，保留一位小数
const isCardSize = value => typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= 30;
const roundCardSize = value => Math.round(value * 10) / 10;
function hex8(color) {
  if (typeof color !== 'string') return null;
  const hex = color.match(/^#([0-9a-f]{6})([0-9a-f]{2})?$/i);
  if (hex) return '#' + hex[1].toLowerCase() + (hex[2]?.toLowerCase() ?? 'ff');
  const rgb = color.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0|1|0?\.\d+|1\.\d+))?\s*\)$/i);
  if (!rgb) return null;
  const channels = [rgb[1],rgb[2],rgb[3]].map(part => Math.min(255,Number(part)).toString(16).padStart(2,'0')).join('');
  const alpha = rgb[4] === undefined ? 255 : Math.round(Number(rgb[4]) * 255);
  return '#' + channels + alpha.toString(16).padStart(2,'0');
}
function cellColor(color, opacity, fallback) {
  if (/^#[0-9a-f]{6}$/i.test(color) && isInteger(opacity,0,100)) {
    return '#' + color.slice(1).toLowerCase() + Math.round(opacity / 100 * 255).toString(16).padStart(2,'0');
  }
  return hex8(color) ?? fallback;
}

function imageType(bytes) {
  if (bytes.length >= 45 && bytes.subarray(0, 8).equals(pngSignature)
    && bytes.toString('ascii', 12, 16) === 'IHDR'
    && bytes.toString('ascii', -8, -4) === 'IEND') return 'image/png';
  if (bytes.length >= 16 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    && bytes.at(-2) === 255 && bytes.at(-1) === 217) return 'image/jpeg';
  if (bytes.length >= 20 && bytes.toString('ascii', 0, 4) === 'RIFF'
    && bytes.toString('ascii', 8, 12) === 'WEBP'
    && ['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('ascii', 12, 16))
    && bytes.readUInt32LE(4) === bytes.length - 8) return 'image/webp';
  return null;
}

export async function readUploadedImage(req) {
  let size = 0;
  const chunks = [];
  if (Number(req.headers['content-length']) <= maxBytes || !req.headers['content-length']) {
    for await (const chunk of req.iterator({destroyOnReturn:false})) {
      size += chunk.length;
      if (size > maxBytes) break;
      chunks.push(chunk);
    }
    if (size <= maxBytes) {
      const bytes = Buffer.concat(chunks, size);
      const type = imageType(bytes);
      if (!type || req.headers['content-type'] !== type) return {status:415,error:'请选择有效的 JPG、PNG 或 WebP 图片。'};
      return {bytes,type};
    }
  }
  req.resume();
  return {status:413,error:'图片不能超过 10 MB。'};
}

export function createAppearanceSettings(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS site_images (
    key TEXT PRIMARY KEY,
    revision TEXT NOT NULL,
    type TEXT NOT NULL,
    data BLOB NOT NULL
  )`);
  db.exec('CREATE TABLE IF NOT EXISTS appearance_settings (key TEXT PRIMARY KEY, data TEXT NOT NULL)');
  const revision = db.prepare('SELECT revision FROM site_images WHERE key = ?');
  const image = db.prepare('SELECT type, data FROM site_images WHERE key = ?');
  const save = db.prepare(`INSERT INTO site_images VALUES (?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET revision = excluded.revision, type = excluded.type, data = excluded.data`);
  const readUiRow = db.prepare('SELECT data FROM appearance_settings WHERE key = ?');
  const saveUiRow = db.prepare('INSERT INTO appearance_settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data');
  const key = 'appearance.lobbyBackground';

  function ui() {
    let stored = {};
    try { stored = JSON.parse(readUiRow.get('interface')?.data ?? '{}'); } catch {}
    const cell = stored.emptyCell ?? {};
    return {
      scale: isInteger(stored.scale,50,200) ? stored.scale : uiDefaults.scale,
      rosterDockScale: isDockScale(stored.rosterDockScale) ? roundDockScale(stored.rosterDockScale) : uiDefaults.rosterDockScale,
      rosterCardWidth: isCardSize(stored.rosterCardWidth) ? roundCardSize(stored.rosterCardWidth) : uiDefaults.rosterCardWidth,
      rosterCardHeight: isCardSize(stored.rosterCardHeight) ? roundCardSize(stored.rosterCardHeight) : uiDefaults.rosterCardHeight,
      rosterMobileCardWidth: isCardSize(stored.rosterMobileCardWidth) ? roundCardSize(stored.rosterMobileCardWidth) : uiDefaults.rosterMobileCardWidth,
      rosterMobileCardHeight: isCardSize(stored.rosterMobileCardHeight) ? roundCardSize(stored.rosterMobileCardHeight) : uiDefaults.rosterMobileCardHeight,
      emptyCell: {
        background: cellColor(cell.background, cell.backgroundOpacity, uiDefaults.emptyCell.background),
        borderColor: cellColor(cell.borderColor, cell.borderOpacity, uiDefaults.emptyCell.borderColor),
        borderWidth: isInteger(cell.borderWidth,0,10) ? cell.borderWidth : uiDefaults.emptyCell.borderWidth
      }
    };
  }

  function read() {
    const row = revision.get(key);
    return {
      lobbyBackground: row ? currentBackground + '?v=' + row.revision : defaultBackground,
      ui: ui()
    };
  }

  function saveInterface(input) {
    const cell = input?.emptyCell;
    if (!isInteger(input?.scale,50,200)) return {status:400, error:'界面尺寸比例应为 50–200 的整数。'};
    if (!cell || !isColor(cell.background) || !isColor(cell.borderColor) || !isInteger(cell.borderWidth,0,10)) {
      return {status:400, error:'请填写有效的 RGBA 颜色和描边粗细。'};
    }
    // 兼容旧版后台，未提交的卡片设置沿用已保存的值。
    const current = ui();
    const dockScale = input.rosterDockScale === undefined ? current.rosterDockScale : input.rosterDockScale;
    if (!isDockScale(dockScale)) return {status:400, error:'干员卡片最大放大倍数应为 1–2 之间的数值。'};
    const cardWidth = input.rosterCardWidth === undefined ? current.rosterCardWidth : input.rosterCardWidth;
    const cardHeight = input.rosterCardHeight === undefined ? current.rosterCardHeight : input.rosterCardHeight;
    const mobileCardWidth = input.rosterMobileCardWidth === undefined ? current.rosterMobileCardWidth : input.rosterMobileCardWidth;
    const mobileCardHeight = input.rosterMobileCardHeight === undefined ? current.rosterMobileCardHeight : input.rosterMobileCardHeight;
    if (![cardWidth, cardHeight, mobileCardWidth, mobileCardHeight].every(isCardSize)) {
      return {status:400, error:'桌面端和手机端的干员卡片宽高应为 1–30 之间的百分比数值。'};
    }
    saveUiRow.run('interface', JSON.stringify({
      scale: input.scale,
      rosterDockScale: roundDockScale(dockScale),
      rosterCardWidth: roundCardSize(cardWidth),
      rosterCardHeight: roundCardSize(cardHeight),
      rosterMobileCardWidth: roundCardSize(mobileCardWidth),
      rosterMobileCardHeight: roundCardSize(mobileCardHeight),
      emptyCell: {
        background: hex8(cell.background),
        borderColor: hex8(cell.borderColor),
        borderWidth: cell.borderWidth
      }
    }));
    return {status:200, ...read()};
  }

  async function upload(req, res, json) {
    const result = await readUploadedImage(req);
    if (result.error) return json(res, result.status, {error:result.error});
    save.run(key, randomUUID(), result.type, result.bytes);
    return json(res, 200, read());
  }

  function serve(req, res, json, version) {
    if (version !== null && revision.get(key)?.revision !== version) {
      return json(res, 404, {error:'大厅背景已更新。'});
    }
    const row = image.get(key);
    if (!row) return json(res, 404, {error:'没有上传的大厅背景。'});
    res.writeHead(200, {
      'Content-Type': row.type,
      'Content-Length': row.data.length,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': version ? 'public, max-age=31536000, immutable' : 'no-cache'
    });
    res.end(req.method === 'HEAD' ? undefined : row.data);
  }

  return {read, saveInterface, upload, serve, mediaPath: currentBackground};
}
