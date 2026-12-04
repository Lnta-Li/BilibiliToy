import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { localOperatorImage, migrateOperatorImage } from './operator-images.mjs';

const seed = JSON.parse(readFileSync(new URL('./operators.json', import.meta.url), 'utf8'));
export const roles = ['突击', '侦察', '工程', '支援'];

function text(value, max) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw new Error();
  return value.trim();
}

function image(value) {
  if (!localOperatorImage(value)) throw new Error();
  return value;
}

export function createOperators(db) {
  db.exec('CREATE TABLE IF NOT EXISTS operators (id TEXT PRIMARY KEY, position INTEGER NOT NULL, data TEXT NOT NULL)');
  const insert = db.prepare('INSERT OR IGNORE INTO operators VALUES (?, ?, ?)');
  const list = db.prepare('SELECT id, data FROM operators ORDER BY position, id');
  const update = db.prepare('UPDATE operators SET data = ? WHERE id = ?');
  db.exec('BEGIN IMMEDIATE');
  try {
    seed.forEach(({id, ...data}, position) => insert.run(id, position, JSON.stringify(data)));
    db.exec("UPDATE operators SET data = json_remove(data, '$.skills') WHERE json_type(data, '$.skills') IS NOT NULL");
    for (const row of list.all()) {
      const record = JSON.parse(row.data);
      const avatar = migrateOperatorImage(record.avatar);
      const background = migrateOperatorImage(record.background);
      if (avatar !== record.avatar || background !== record.background) {
        update.run(JSON.stringify({...record,avatar,background}),row.id);
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  const create = db.prepare('INSERT INTO operators SELECT ?, COALESCE(MAX(position), -1) + 1, ? FROM operators');
  return {
    list: () => list.all().map(row => ({id:row.id, ...JSON.parse(row.data)})),
    save(value, id) {
      let entry;
      try {
        if (!roles.includes(value.role)) throw new Error();
        entry = {
          name:text(value.name, 40), fullName:text(value.fullName, 100), shortName:text(value.shortName, 40),
          role:value.role, bio:text(value.bio, 1600), avatar:image(value.avatar), background:image(value.background)
        };
      } catch {
        return {status:400, error:'请填写完整资料，并上传有效的头像和背景图片。'};
      }
      const data = JSON.stringify(entry);
      if (id) {
        if (!update.run(data, id).changes) return {status:404, error:'该干员不存在。'};
      } else {
        id = randomUUID();
        create.run(id, data);
      }
      return {status:200, operator:{id, ...entry}};
    }
  };
}
