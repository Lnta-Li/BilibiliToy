import {imageFiles, imageGroups, imageSlots} from './game-asset-config.js';

const base = new URL('./', import.meta.url);
const memory = new Map();
const bindings = new WeakMap();
const fallbackItem = 'media/items/defaults/collectible.png';
const loaded = new Map();
let cache;
let liveGroups;

function imageCache() {
  // 使用作品路径隔离同域名下的不同 Toy。
  cache ??= Promise.resolve().then(() => caches.open('game-images-v1:' + base.pathname)).catch(() => null);
  return cache;
}

export async function pruneGameImageCache() {
  if (!imageFiles) return;
  try {
    const store = await imageCache();
    if (!store) return;
    const current = new Set(Object.values(imageFiles).map(file => new URL(file, base).href));
    for (const request of await store.keys()) {
      if (!current.has(request.url)) await store.delete(request);
    }
  } catch {
    // WebView 可以限制存储权限或主动回收缓存。
  }
}

function logicalPath(path) {
  return path?.replace(/^\//, '');
}

function bundledImage(path) {
  const file = imageFiles[logicalPath(path)];
  if (!file) throw new Error('包内缺少图片：' + path);
  const url = new URL(file, base).href;
  if (!memory.has(url)) {
    const load = async () => {
      const store = await imageCache();
      let response = await store?.match(url).catch(() => undefined);
      const cached = !!response;
      response ??= await fetch(url, {cache:'force-cache', signal:AbortSignal.timeout(20000)});
      if (!response.ok || !response.headers.get('Content-Type')?.startsWith('image/')) {
        throw new Error('图片读取失败：' + path);
      }
      const source = URL.createObjectURL(await response.clone().blob());
      try {
        await decode(source);
      } catch (error) {
        URL.revokeObjectURL(source);
        if (cached) await store.delete(url).catch(() => {});
        throw error;
      }
      if (!cached) await store?.put(url, response).catch(() => {});
      return source;
    };
    memory.set(url, load().catch(error => {
      memory.delete(url);
      throw error;
    }));
  }
  return memory.get(url);
}

async function decode(url) {
  const image = new Image();
  image.src = url;
  await image.decode();
}

export function gameImage(path, slot, fallback) {
  if (!imageFiles) return path ? new URL(logicalPath(path), base).href : '';
  const selected = imageSlots[slot] ?? logicalPath(path);
  if (selected && Object.hasOwn(imageFiles, selected)) return bundledImage(selected);
  const replacement = fallback ?? (selected?.startsWith('media/items/') ? fallbackItem : '');
  return replacement ? bundledImage(replacement) : '';
}

export function setGameImage(image, path, slot, fallback) {
  const source = gameImage(path, slot, fallback);
  bindings.set(image, source);
  if (typeof source === 'string') {
    if (source) image.src = source;
    else image.removeAttribute('src');
    return;
  }
  source.then(url => {
    if (bindings.get(image) === source) image.src = url;
  }).catch(() => {
    if (bindings.get(image) === source) image.removeAttribute('src');
  });
}

async function groups() {
  if (imageGroups) return imageGroups;
  if (!liveGroups) {
    liveGroups = fetch(new URL('game-images.json', base), {signal:AbortSignal.timeout(15000)}).then(async response => {
      if (!response.ok) throw new Error('无法读取资源清单');
      return response.json();
    }).catch(error => {
      liveGroups = undefined;
      throw error;
    });
  }
  return liveGroups;
}

export async function preloadImageGroup(group, onProgress = () => {}) {
  const paths = (await groups())[group];
  if (!Array.isArray(paths) || !paths.length) throw new Error('缺少资源分组：' + group);
  const queue = [...new Set(paths)];
  let cursor = 0;
  let complete = 0;
  let failure;
  onProgress(0, queue.length);
  async function worker() {
    while (cursor < queue.length) {
      const path = queue[cursor++];
      try {
        if (imageFiles) await bundledImage(path);
        else {
          if (!loaded.has(path)) {
            loaded.set(path, decode(gameImage(path)).catch(error => {
              loaded.delete(path);
              throw error;
            }));
          }
          await loaded.get(path);
        }
        onProgress(++complete, queue.length);
      } catch {
        failure ??= path;
      }
    }
  }
  await Promise.all(Array.from({length: Math.min(6, queue.length)}, worker));
  if (failure) {
    liveGroups = undefined;
    throw new Error('部分资源加载失败，请重试。');
  }
}
