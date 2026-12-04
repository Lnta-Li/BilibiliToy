import { createHash, randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { readUploadedImage } from './appearance.mjs';

const directory = 'media/operators/';
const uploads = directory + 'uploads/';
const formats = {jpg:'image/jpeg', png:'image/png', webp:'image/webp'};
const legacyPrefix = 'https://game.gtimg.cn/images/dfm/cp/a20240906main/';
const defaults = /^p4_(?:m|img)(?:[1-9]|1[0-8])\.(jpg|png)$/;
const pattern = /^media\/operators\/(?:defaults\/p4_(?:m|img)(?:[1-9]|1[0-8])\.(?:jpg|png)|uploads\/[a-f0-9]{64}\.(?:jpg|png|webp))$/;
const publicFile = path => new URL('./public/' + path, import.meta.url);

export function operatorAsset(path) {
  if (!pattern.test(path)) return null;
  return [path, formats[path.split('.').at(-1)]];
}

export function localOperatorImage(path) {
  return typeof path === 'string' && operatorAsset(path) && statSync(publicFile(path), {throwIfNoEntry:false})?.isFile();
}

export function migrateOperatorImage(path) {
  if (typeof path !== 'string' || !path.startsWith(legacyPrefix)) return path;
  const name = path.slice(legacyPrefix.length);
  const local = directory + 'defaults/' + name;
  return defaults.test(name) && localOperatorImage(local) ? local : path;
}

export async function uploadOperatorImage(req) {
  return uploadMediaImage(req,uploads);
}

export async function uploadMediaImage(req, folder) {
  const result = await readUploadedImage(req);
  if (result.error) return result;
  const extension = Object.keys(formats).find(key => formats[key] === result.type);
  const path = folder + createHash('sha256').update(result.bytes).digest('hex') + '.' + extension;
  const exists = () => statSync(publicFile(path),{throwIfNoEntry:false})?.isFile();
  if (exists()) return {status:200,path};
  await mkdir(publicFile(folder), {recursive:true});
  const staging = publicFile(folder + randomUUID() + '.tmp');
  try {
    await writeFile(staging,result.bytes,{flag:'wx'});
    try {
      await rename(staging,publicFile(path));
    } catch (error) {
      if (!exists()) throw error;
    }
  } finally {
    await rm(staging,{force:true});
  }
  return {status:200,path};
}
