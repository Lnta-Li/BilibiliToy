import { createHash, randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { readUploadedImage } from './appearance.mjs';

const directory = 'media/operators/';
const uploads = directory + 'uploads/';
// 允许的图片扩展名与对应 MIME。新增格式只改这一处，路径校验规则不用动。
const formats = {jpg:'image/jpeg', png:'image/png', webp:'image/webp'};
// 各目录允许的文件主干（不含扩展名）。
const stems = {
  defaults: /^p4_(?:m|img)(?:[1-9]|1[0-8])$/,
  uploads: /^[a-f0-9]{64}$/
};
// 只约束目录与「主干.扩展名」结构，扩展名是否可用交给 formats 判断。
const pattern = /^media\/operators\/(defaults|uploads)\/([^/]+)\.([^./]+)$/;
const publicFile = path => new URL('./public/' + path, import.meta.url);

export function operatorAsset(path) {
  const match = typeof path === 'string' ? pattern.exec(path) : null;
  if (!match) return null;
  const [, folder, stem, extension] = match;
  const type = Object.hasOwn(formats, extension) ? formats[extension] : null;
  if (!type || !stems[folder].test(stem)) return null;
  return [path, type];
}

export function localOperatorImage(path) {
  return typeof path === 'string' && operatorAsset(path) && statSync(publicFile(path), {throwIfNoEntry:false})?.isFile();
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
