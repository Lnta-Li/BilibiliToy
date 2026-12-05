import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { backup, DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';

const [websitePath, toyPath, outputPath] = process.argv.slice(2).map(path => resolve(path));
assert.ok(websitePath && toyPath && outputPath && new Set([websitePath,toyPath,outputPath]).size === 3,
  'Usage: node merge-databases.mjs WEBSITE TOY NEW_DATABASE');
assert.ok(existsSync(websitePath) && existsSync(toyPath) && !existsSync(outputPath),
  'Both original databases must exist and the output must be new.');

const readOnly = path => pathToFileURL(path).href + '?mode=ro';
const website = new DatabaseSync(readOnly(websitePath), {readOnly:true});
const toy = new DatabaseSync(readOnly(toyPath), {readOnly:true});
await backup(website, outputPath);
await backup(toy, outputPath + '.toy-snapshot');
website.close();
toy.close();

const db = new DatabaseSync(outputPath);
const tables = ['appearance_settings','deleted_item_definitions','inventory_settings','item_definitions',
  'market_books','market_depth','market_listings','operators','player_inventories','site_images','visitors'];
const schemaTables = schema => db.prepare(
  `SELECT name FROM ${schema}.sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
).all().map(row => row.name);
const count = (schema,table) => db.prepare(`SELECT COUNT(*) AS n FROM ${schema}.${table}`).get().n;
const copyMissing = (table,key) => db.exec(
  `INSERT INTO main.${table} SELECT b.* FROM toy.${table} b
   WHERE NOT EXISTS (SELECT 1 FROM main.${table} a WHERE a.${key}=b.${key})`
);

try {
  db.prepare('ATTACH DATABASE ? AS toy').run(readOnly(outputPath + '.toy-snapshot'));
  for (const schema of ['main','toy']) {
    assert.deepEqual(schemaTables(schema), tables);
    assert.equal(db.prepare(`PRAGMA ${schema}.integrity_check`).get().integrity_check,'ok');
  }
  for (const table of tables) {
    assert.deepEqual(db.prepare(`PRAGMA main.table_info(${table})`).all(),
      db.prepare(`PRAGMA toy.table_info(${table})`).all(), `Schema mismatch in ${table}`);
  }

  const websiteId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  const toyId = /^toy:[a-f0-9]{64}$/;
  for (const [schema,pattern] of [['main',websiteId],['toy',toyId]]) {
    for (const [table,key] of [['visitors','id'],['player_inventories','visitor'],['market_listings','visitor']]) {
      assert.ok(db.prepare(`SELECT ${key} AS id FROM ${schema}.${table}`).all().every(({id}) => pattern.test(id)),
        `Unexpected account namespace in ${schema}.${table}`);
    }
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const table of ['appearance_settings','inventory_settings','operators','item_definitions']) {
      const key = table.endsWith('_settings') ? 'key' : 'id';
      const position = table === 'operators' ? ' OR a.position IS NOT b.position' : '';
      const differences = db.prepare(
        `SELECT a.data AS web,b.data AS toy FROM main.${table} a JOIN toy.${table} b USING(${key})
         WHERE a.data IS NOT b.data${position}`
      ).all();
      for (const row of differences) {
        const webData = JSON.parse(row.web);
        const toyData = JSON.parse(row.toy);
        if (table === 'item_definitions') {
          delete webData.grid;
          delete toyData.grid;
        }
        assert.ok(isDeepStrictEqual(webData,toyData), `Unresolved configuration conflict in ${table}`);
      }
      copyMissing(table,key);
    }
    assert.equal(db.prepare(
      'SELECT COUNT(*) AS n FROM main.site_images a JOIN toy.site_images b USING(key) WHERE a.type IS NOT b.type OR a.data IS NOT b.data'
    ).get().n,0,'Unresolved uploaded image conflict');
    copyMissing('site_images','key');
    copyMissing('deleted_item_definitions','id');
    assert.equal(db.prepare(
      'SELECT COUNT(*) AS n FROM main.item_definitions JOIN main.deleted_item_definitions USING(id)'
    ).get().n,0,'An item definition conflicts with a deletion');

    // Website quotes become the shared system market. Preserve all player orders independently.
    copyMissing('market_books','item');
    copyMissing('market_depth','item');
    for (const [table,key] of [['visitors','id'],['player_inventories','visitor']]) {
      const expected = count('main',table) + count('toy',table);
      copyMissing(table,key);
      assert.equal(count('main',table),expected,`Account collision in ${table}`);
    }
    const listingCount = count('main','market_listings') + count('toy','market_listings');
    db.exec(`INSERT INTO main.market_listings (visitor,item,price,quantity,units)
             SELECT visitor,item,price,quantity,units FROM toy.market_listings ORDER BY id`);
    assert.equal(count('main','market_listings'),listingCount);
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM main.market_listings orders
      LEFT JOIN main.player_inventories accounts ON accounts.visitor=orders.visitor
      LEFT JOIN main.item_definitions items ON items.id=orders.item
      WHERE accounts.visitor IS NULL OR items.id IS NULL`).get().n,0,'An order has no account or item');
    assert.equal(db.prepare('PRAGMA main.integrity_check').get().integrity_check,'ok');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  console.log(JSON.stringify(Object.fromEntries(tables.map(table => [table,count('main',table)]))));
} finally {
  db.close();
}
