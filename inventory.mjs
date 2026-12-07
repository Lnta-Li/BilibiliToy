import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import {
  types, shape, fits, firstFree, itemSize, wornSlots, carriedAreas,
  isWarehouseItem, mainWarehouse, isStorageArea, isExpansionSlot, expansionSlot, maxExpansionSlots,
  defaultWarehouses, storageWarehouses, inventoryGrid, warehouseUpgradeRows, warehouseMaxRows,
  canPlaceInArea, containerBlocks, transferTypes,
  defaultQualityColors, defaultContainerGap, defaultItemGap, defaultMobileItemGap, defaultItemHover, defaultTransferRules,
  marketOrderLimit, currencyName, isWeapon, relocate, validInventory, warehouseSortGroup, warehouseSortSettings,
  defaultItemActions, isBound
} from './public/inventory-model.js';
import {createOrderBook,listingLimit,marketCatalog,priceBounds} from './market.mjs';
import {createInventoryActions} from './inventory-actions.mjs';

const retired = new Set([
  'warehouse-large', 'extension-small', 'helmet-light', 'armor-field', 'rig-patrol', 'rig-assault', 'backpack-light', 'backpack-expedition', 'secure-basic', 'secure-pro', 'rifle-field', 'rifle-scout', 'sidearm-field', 'melee-field', 'med-bandage', 'med-kit', 'med-stamina', 'ammo-field', 'attachment-optic', 'supply-water', 'collectible-module'
]);
const imagePattern = /^media\/items\/[a-f0-9]{64}\.(?:jpg|png|webp)$/;
const defaultPattern = /^media\/items\/defaults\/([a-z]+)\.png$/;
const referencePattern = /^media\/items\/reference\/(?:[0-9]{8,12}|safe-(?:1x2|2x2|2x3|3x3))\.webp$/;
const slotPattern = /^media\/items\/slots\/(?:helmet|armor|chest|bag|pistol|weapon)\.png$/;
const referenceItems = JSON.parse(readFileSync(new URL('./reference-items.json',import.meta.url),'utf8'));
const referenceLayouts = new Map(referenceItems.filter(item=>item.grid?.layout).map(item=>[item.id,item.grid]));
const fallbackIcons = {key:'collectible',repair:'supply',mandel:'collectible'};
const hexColor = /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/i;
const rgbaColor = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(?:0|1|0?\.\d+|1\.\d+))?\s*\)$/i;
const isColor = value => {
  if (typeof value !== 'string') return false;
  if (hexColor.test(value)) return true;
  const match = rgbaColor.exec(value);
  return !!match && [match[1],match[2],match[3]].every(part => Number(part) <= 255);
};
function hex8(color) {
  if (typeof color !== 'string') return null;
  const hex = color.match(/^#([0-9a-f]{6})([0-9a-f]{2})?$/i);
  if (hex) return '#' + hex[1].toLowerCase() + (hex[2]?.toLowerCase() ?? 'ff');
  const rgb = color.match(/^rgba?\(([^)]+)\)$/i);
  if (!rgb) return null;
  const parts = rgb[1].split(',').map(part => parseFloat(part));
  if (parts.length < 3 || !parts.slice(0,3).every(part => Number.isFinite(part))) return null;
  const channels = parts.slice(0,3).map(part => Math.max(0,Math.min(255,Math.round(part))).toString(16).padStart(2,'0')).join('');
  const alpha = parts.length > 3 && Number.isFinite(parts[3]) ? Math.round(Math.max(0,Math.min(1,parts[3])) * 255) : 255;
  return '#' + channels + alpha.toString(16).padStart(2,'0');
}
const iconFor = type => 'media/items/defaults/' + (fallbackIcons[type] ?? type) + '.png';
export const itemFormats = {jpg:'image/jpeg',png:'image/png',webp:'image/webp'};
export function itemAsset(path) {
  if (slotPattern.test(path)) return [path,itemFormats.png];
  const icon = defaultPattern.exec(path);
  if (icon && Object.hasOwn(types,icon[1]) && !Object.hasOwn(fallbackIcons,icon[1])) return [path,itemFormats.png];
  if (referencePattern.test(path)) return [path,itemFormats.webp];
  return imagePattern.test(path) ? [path,itemFormats[path.split('.').at(-1)]] : null;
}

function number(value,min,max,message) {
  if (!Number.isInteger(value) || value<min || value>max) throw new Error(message);
  return value;
}

function definition(input,id) {
  if (typeof input?.name!=='string' || !input.name.trim() || input.name.trim().length>80) throw new Error('请输入 1–80 字的物品名称。');
  if (isWarehouseItem(input.type)) throw new Error('主仓库只能通过升级扩容。');
  if (typeof input.type!=='string' || !Object.hasOwn(types,input.type)) throw new Error('请选择物品类型。');
  const {type} = input;
  const image = input.image ?? '';
  if (image!=='' && (typeof image!=='string' || !itemAsset(image)
    || !statSync(new URL('./public/'+image,import.meta.url),{throwIfNoEntry:false})?.isFile())) throw new Error('物品图片需要通过后台上传。');
  const attributes = {};
  for (const key of Object.keys(types[type].fields ?? {})) {
    const value=input.attributes?.[key];
    if (value != null) attributes[key] = number(value,key==='handling' || key==='stability' ? -10000:0,1000000,'请填写有效的物品属性。');
  }
  const grid=shape(type,input.grid);
  const allowedTypes=input.allowedTypes;
  if (type==='expansion' && (!containerBlocks(grid) || !Array.isArray(allowedTypes) || !allowedTypes.length
    || new Set(allowedTypes).size!==allowedTypes.length || allowedTypes.some(key=>!transferTypes.includes(key)))) {
    throw new Error('扩容仓库需要有效的矩形分区，并至少允许收纳一种物品。');
  }
  return {
    id,name:input.name.trim(),type,
    width:number(input.width,1,9,'物品横向尺寸为 1–9 格。'),
    height:number(input.height,1,12,'物品纵向尺寸为 1–12 格。'),
    value:number(input.value,0,1000000000,'物品估值超出范围。'),
    image, attributes, grid,
    ...(type==='expansion' ? {allowedTypes} : {}),
    ...(!isWeapon(type) && input.grade!=null ? {grade:number(input.grade,1,6,'物品品质为 1–6 级。')} : {})
  };
}

const expansionTemplates=[
  {id:'expansion-weapons',name:'初级武器箱',width:2,height:2,value:329000,grade:4,columns:9,rows:4,image:'media/items/reference/20010010001.webp',allowedTypes:['rifle','sidearm','melee','attachment']},
  {id:'expansion-df-20010020001',name:'中级武器箱',width:2,height:2,value:1927800,grade:4,columns:9,rows:6,image:'media/items/reference/20010020001.webp',allowedTypes:['rifle','sidearm','melee','attachment']},
  {id:'expansion-df-20010030001',name:'高级武器箱',width:3,height:2,value:3304800,grade:5,columns:9,rows:8,image:'media/items/reference/20010030001.webp',allowedTypes:['rifle','sidearm','melee','attachment']},
  {id:'expansion-df-20010040001',name:'黄金武器箱',width:3,height:3,value:10080000,grade:6,columns:9,rows:20,image:'media/items/reference/20010040001.webp',allowedTypes:['rifle','sidearm','melee','attachment']},
  {id:'expansion-df-20010050001',name:'G.T.I武器箱',width:3,height:3,value:5508000,grade:6,columns:9,rows:12,image:'media/items/reference/20010050001.webp',allowedTypes:['rifle','sidearm','melee','attachment']},
  {id:'expansion-equipment-small',name:'初级装备箱',width:2,height:2,value:160000,grade:4,columns:9,rows:5,image:'media/items/reference/20020010001.webp',allowedTypes:['helmet','armor','rig','backpack','secure']},
  {id:'expansion-equipment-medium',name:'中级装备箱',width:2,height:2,value:1530900,grade:4,columns:9,rows:6,image:'media/items/reference/20020020001.webp',allowedTypes:['helmet','armor','rig','backpack','secure']},
  {id:'expansion-equipment-large',name:'高级装备箱',width:3,height:2,value:2624400,grade:5,columns:9,rows:8,image:'media/items/reference/20020030001.webp',allowedTypes:['helmet','armor','rig','backpack','secure']},
  {id:'expansion-df-20020040001',name:'G.T.I装备箱',width:3,height:3,value:5103000,grade:6,columns:9,rows:14,image:'media/items/reference/20020040001.webp',allowedTypes:['helmet','armor','rig','backpack','secure']},
  {id:'expansion-df-20030010000',name:'新手材料箱',width:2,height:2,value:165375,grade:2,columns:9,rows:2,image:'media/items/reference/20030010000.webp',allowedTypes:['collectible','mandel']},
  {id:'expansion-collectibles',name:'初级材料箱',width:2,height:2,value:826875,grade:3,columns:9,rows:4,image:'media/items/reference/20030010001.webp',allowedTypes:['collectible','mandel']},
  {id:'expansion-df-20030020001',name:'中级材料箱',width:2,height:2,value:1736438,grade:4,columns:9,rows:6,image:'media/items/reference/20030020001.webp',allowedTypes:['collectible','mandel']},
  {id:'expansion-df-20030030001',name:'高级材料箱',width:3,height:2,value:3720938,grade:5,columns:9,rows:10,image:'media/items/reference/20030030001.webp',allowedTypes:['collectible','mandel']},
  {id:'expansion-df-20030040001',name:'G.T.I材料箱',width:3,height:3,value:6615000,grade:6,columns:9,rows:16,image:'media/items/reference/20030040001.webp',allowedTypes:['collectible','mandel']},
  {id:'expansion-df-20030050001',name:'高级藏品箱',width:3,height:2,value:4975425,grade:6,columns:9,rows:12,image:'media/items/reference/20030050001.webp',allowedTypes:['collectible','mandel']},
  {id:'expansion-df-20030060001',name:'中级藏品箱',width:2,height:2,value:1934888,grade:5,columns:9,rows:6,image:'media/items/reference/20030060001.webp',allowedTypes:['collectible','mandel']},
  {id:'expansion-df-20090010001',name:'初级物品箱',width:2,height:2,value:5468000,grade:4,columns:9,rows:16,image:'media/items/reference/20090010001.webp',allowedTypes:['rifle','sidearm','melee','helmet','armor','rig','backpack','secure','medicine','ammunition','attachment','supply','key','repair','mandel','collectible']},
  {id:'expansion-df-20090020001',name:'中级物品箱',width:3,height:2,value:15120000,grade:5,columns:9,rows:20,image:'media/items/reference/20090020001.webp',allowedTypes:['rifle','sidearm','melee','helmet','armor','rig','backpack','secure','medicine','ammunition','attachment','supply','key','repair','mandel','collectible']},
  {id:'expansion-df-20090030001',name:'高级物品箱',width:3,height:2,value:6415200,grade:5,columns:9,rows:8,image:'media/items/reference/20090030001.webp',allowedTypes:['rifle','sidearm','melee','helmet','armor','rig','backpack','secure','medicine','ammunition','attachment','supply','key','repair','mandel','collectible']},
  {id:'expansion-df-20090040001',name:'G.T.I物品箱',width:3,height:3,value:8910000,grade:6,columns:9,rows:10,image:'media/items/reference/20090040001.webp',allowedTypes:['rifle','sidearm','melee','helmet','armor','rig','backpack','secure','medicine','ammunition','attachment','supply','key','repair','mandel','collectible']},
  {id:'expansion-df-20090050001',name:'高级权限物品箱',width:3,height:3,value:0,grade:1,columns:9,rows:4,image:'media/items/reference/20090050001.webp',allowedTypes:['rifle','sidearm','melee','helmet','armor','rig','backpack','secure','medicine','ammunition','attachment','supply','key','repair','mandel','collectible']},
  {id:'expansion-df-20100010001',name:'配件箱',width:2,height:2,value:313000,grade:5,columns:9,rows:6,image:'media/items/reference/20100010001.webp',allowedTypes:['attachment']},
  {id:'expansion-ammo',name:'初级弹药箱',width:2,height:2,value:499500,grade:3,columns:9,rows:4,image:'media/items/reference/20120010001.webp',allowedTypes:['ammunition']},
  {id:'expansion-df-20120020001',name:'高级弹药箱',width:3,height:2,value:1798200,grade:5,columns:9,rows:8,image:'media/items/reference/20120020001.webp',allowedTypes:['ammunition']},
  {id:'expansion-df-20120030001',name:'隐秘协议弹药箱',width:2,height:2,value:299700,grade:2,columns:9,rows:3,image:'media/items/reference/20120030001.webp',allowedTypes:['ammunition']},
  {id:'expansion-medical',name:'初级医药箱',width:2,height:2,value:624375,grade:3,columns:9,rows:4,image:'media/items/reference/20130010001.webp',allowedTypes:['medicine','supply','repair']},
  {id:'expansion-df-20130020001',name:'高级医药箱',width:3,height:2,value:2247750,grade:5,columns:9,rows:8,image:'media/items/reference/20130020001.webp',allowedTypes:['medicine','supply','repair']},
  {id:'expansion-keys',name:'钥匙箱',width:2,height:2,value:593000,grade:5,columns:9,rows:5,image:'media/items/reference/20140010001.webp',allowedTypes:['key']},
  {id:'expansion-df-20150010001',name:'初级档案箱',width:2,height:2,value:945000,grade:3,columns:9,rows:4,image:'media/items/reference/20150010001.webp',allowedTypes:['collectible']},
  {id:'expansion-df-20200000001',name:'高级钓鱼箱',width:3,height:2,value:3720938,grade:5,columns:9,rows:10,image:'media/items/reference/20200000001.webp',allowedTypes:['collectible','mandel']},
].map(({id,name,width,height,value,grade,columns,rows,image,allowedTypes})=>definition({
  name,type:'expansion',width,height,value,grade,image,grid:{columns,rows},allowedTypes},id));

function mergeMainStorage(state,defs,removed=new Set()) {
  const {warehouseOrder,warehouseUpgrades,...rest}=state;
  const upgrades=Object.values(warehouseUpgrades ?? {}).reduce((total,count)=>
    total+(Number.isSafeInteger(count)&&count>0 ? count : 0),0);
  const items=state.items.filter(item=>!removed.has(item.item));
  const index=items.map(item=>({item,definition:defs.get(item.item)}));
  if (index.some(({definition})=>!definition)) throw new Error('旧库存存在缺少模板的物品。');
  const stored=index.filter(({item,definition})=>item.at.area && !carriedAreas.includes(item.at.area)
    || item.at.slot && definition.type==='expansion');
  const base=defaultWarehouses.main.grid;
  const maxPackingRows=stored.reduce((rows,{definition})=>rows+Math.max(definition.width,definition.height),0);
  const positions=packWarehouse(stored,{...base,rows:Math.max(base.rows,maxPackingRows)},mainWarehouse,false,true);
  if (positions.size!==stored.length) throw new Error('旧库存中有物品无法放入主仓库。');
  let needed=base.rows;
  for (const {item,definition} of stored) {
    const at=positions.get(item.id);
    needed=Math.max(needed,at.y+itemSize(definition,at.rotated)[1]);
  }
  const level=Math.max(upgrades,Math.ceil((needed-base.rows)/warehouseUpgradeRows));
  const moved=items.map(item=>positions.has(item.id) ? {...item,at:positions.get(item.id)} : item);
  const next={...rest,items:moved,...(level ? {warehouseUpgrades:{main:level}} : {})};
  if (!validInventory(moved,defs,inventoryGrid(next.warehouseUpgrades))) throw new Error('旧库存存在无效的格子位置。');
  return next;
}

const defaultExpansionSlotCount=3;

function expansionSlotCount(state) {
  return Math.max(defaultExpansionSlotCount,state.expansionSlotCount ?? 0);
}

function unlockedExpansionSlots(state) {
  return Array.from({length:expansionSlotCount(state)},(_,index)=>expansionSlot(index+1));
}

function editExpansion(state,defs,action,warehouses,getGrid) {
  const {slot,id}=action;
  const unlocked=unlockedExpansionSlots(state);
  if (!unlocked.includes(slot)) throw new Error('该扩容槽尚未解锁。');
  const item=state.items.find(unit=>unit.id===id);
  if (!item || defs.get(item.item)?.type!=='expansion') throw new Error('请选择可用的扩容箱。');
  const installed=state.items.find(unit=>unit.at.slot===slot);
  const nonempty=area=>state.items.some(unit=>unit.at.area===area);
  const free=(items,box)=>firstFree(items,defs,box,mainWarehouse,false,getGrid)
    ?? firstFree(items,defs,box,mainWarehouse,true,getGrid);

  if (action.kind==='uninstallExpansion') {
    if (installed!==item) throw new Error('该扩容箱已不在槽位中。');
    if (nonempty(slot)) throw new Error('请先移出扩容箱里的物品。');
    const at=free(state.items,item);
    if (!at) throw new Error('主仓库空间不足，无法卸载扩容箱。');
    item.at=at;
    return;
  }

  if (action.kind==='moveExpansion') {
    const from=item.at.slot;
    if (!unlocked.includes(from) || from===slot) throw new Error('请选择另一个已解锁的槽位。');
    // Keep contents with their box when either slot changes.
    state.items=state.items.map(unit=>{
      if (unit===item) return {...unit,at:{slot}};
      if (unit===installed) return {...unit,at:{slot:from}};
      if (unit.at.area===from) return {...unit,at:{...unit.at,area:slot}};
      if (unit.at.area===slot) return {...unit,at:{...unit.at,area:from}};
      return unit;
    });
    return;
  }

  if (!Object.hasOwn(warehouses,item.at.area)
    && !(action.kind==='installExpansion' && carriedAreas.includes(item.at.area))) {
    throw new Error('请选择可安装的扩容箱。');
  }
  if (action.kind==='installExpansion' && installed) throw new Error('该槽位已有扩容箱。');
  if (action.kind==='replaceExpansion') {
    if (!installed || installed.id!==action.replaces) throw new Error('目标槽位的扩容箱已变化。');
    if (nonempty(slot)) throw new Error('请先移出要换下的扩容箱里的物品。');
    const remaining=state.items.filter(unit=>unit!==item);
    const from=item.at;
    const oldBox=defs.get(installed.item);
    const at=canPlaceInArea(oldBox,from.area,undefined,null,warehouses) && fits(remaining,defs,installed,from,getGrid)
      ? from : free(remaining,installed);
    if (!at) throw new Error('仓库空间不足，无法放回换下的扩容箱。');
    installed.at=at;
  }
  item.at={slot};
}

const warehouseNames=new Intl.Collator('zh-CN',{numeric:true});

function packWarehouse(entries,grid,area,turnFirst,ordered=false) {
  const occupied=new Uint16Array(grid.rows);
  const locations=new Map();
  let firstCell=0;
  for (const {item,definition} of entries) {
    const current=!!item.at.rotated;
    const preferred=turnFirst ? !current : current;
    const rotations=definition.width===definition.height ? [current] : [preferred,!preferred];
    const footprints=rotations.map(rotated=>{
      const [width,height]=itemSize(definition,rotated);
      return {width,height,rotated,mask:(1<<width)-1};
    });
    let target;
    search: for (let cell=firstCell;cell<grid.rows*grid.columns;cell++) {
      const y=Math.floor(cell/grid.columns);
      const x=cell%grid.columns;
      for (const {width,height,rotated,mask} of footprints) {
        if (x+width>grid.columns || y+height>grid.rows) continue;
        if (grid.pattern) {
          const group=grid.pattern[y][x];
          if (group==='.' || grid.pattern.slice(y,y+height).some(
            row=>row.slice(x,x+width)!==group.repeat(width))) continue;
        }
        const columns=mask<<x;
        const rows=occupied.subarray(y,y+height);
        if (rows.some(row=>row&columns)) continue;
        for (let row=0;row<rows.length;row++) rows[row]|=columns;
        target={area,x,y,rotated};
        if (ordered) firstCell=cell+1;
        break search;
      }
    }
    if (target) locations.set(item.id,target);
  }
  return locations;
}

function sortWarehouses(items,defs,warehouses,getGrid,preferences) {
  const {mode,direction,order}=warehouseSortSettings(preferences);
  const areas=Object.keys(warehouses).filter(area=>area!==mainWarehouse)
    .sort((a,b)=>warehouses[a].allowed.length-warehouses[b].allowed.length);
  areas.push(mainWarehouse);
  const entries=items.filter(item=>Object.hasOwn(warehouses,item.at.area))
    .map(item=>({item,definition:defs.get(item.item)}));
  entries.sort((a,b)=>(mode==='type'
    ? order.indexOf(warehouseSortGroup(a.definition.type))-order.indexOf(warehouseSortGroup(b.definition.type)) : 0)
    || (direction==='asc' && mode==='value' ? 1 : -1)*(a.definition.value-b.definition.value)
    || warehouseNames.compare(a.definition.name,b.definition.name)
    || a.item.id.localeCompare(b.item.id));
  for (const turnFirst of [false,true]) {
    const locations=new Map();
    for (const area of areas) {
      const eligible=entries.filter(({item,definition})=>!locations.has(item.id)
        && canPlaceInArea(definition,area,undefined,item.at,warehouses));
      for (const [id,at] of packWarehouse(eligible,getGrid(items,defs,area),area,turnFirst)) locations.set(id,at);
    }
    if (locations.size!==entries.length) continue;
    for (const area of areas) {
      const assigned=entries.filter(({item})=>locations.get(item.id).area===area);
      const ordered=packWarehouse(assigned,getGrid(items,defs,area),area,turnFirst,true);
      if (ordered.size===assigned.length) for (const [id,at] of ordered) locations.set(id,at);
    }
    const arranged=items.map(item=>locations.has(item.id) ? {...item,at:locations.get(item.id)} : item);
    if (validInventory(arranged,defs,getGrid)) return arranged;
  }
  throw new Error('仓库空间不足，整理未完成。');
}

export function createInventory(db,{startingCoins=1_000_000,now=Date.now,random=Math.random}={}) {
  db.exec(`CREATE TABLE IF NOT EXISTS item_definitions (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS deleted_item_definitions (id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS player_inventories (visitor TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS inventory_settings (key TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS market_depth (item TEXT PRIMARY KEY, version TEXT NOT NULL, consumed INTEGER NOT NULL)`);
  db.exec('CREATE TABLE IF NOT EXISTS raid_inventory_locks (visitor TEXT PRIMARY KEY, raid TEXT NOT NULL); CREATE TABLE IF NOT EXISTS raid_inventory_receipts (visitor TEXT, raid TEXT, PRIMARY KEY(visitor,raid))');
  const raidLock=db.prepare('SELECT raid FROM raid_inventory_locks WHERE visitor=?');
  const paletteKey='quality-colors';
  const readSetting=db.prepare('SELECT data FROM inventory_settings WHERE key=?');
  const writeSetting=db.prepare('INSERT INTO inventory_settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data');
  const colors=()=>{
    const stored=JSON.parse(readSetting.get(paletteKey)?.data ?? '{}');
    return Object.fromEntries(Object.entries(defaultQualityColors).map(([key,fallback])=>[key,hex8(stored[key]) ?? fallback]));
  };
  const containerGap=()=>JSON.parse(readSetting.get('container-gap')?.data ?? JSON.stringify(defaultContainerGap));
  const itemGap=()=>JSON.parse(readSetting.get('item-gap')?.data ?? JSON.stringify(defaultItemGap));
  const mobileItemGap=()=>JSON.parse(readSetting.get('mobile-item-gap')?.data ?? JSON.stringify(defaultMobileItemGap));
  const itemHover=()=>({...defaultItemHover,...JSON.parse(readSetting.get('item-hover')?.data ?? '{}')});
  const transferRules=()=>{
    const stored=JSON.parse(readSetting.get('transfer-rules')?.data ?? 'null');
    if (!stored) return defaultTransferRules;
    return {...stored,priorities:{...defaultTransferRules.priorities,...stored.priorities}};
  };
  const itemActions=()=>({
    ...defaultItemActions,...JSON.parse(readSetting.get('item-actions')?.data ?? '{}')
  });
  const style=()=>({colors:colors(),containerGap:containerGap(),itemGap:itemGap(),mobileItemGap:mobileItemGap(),itemHover:itemHover()});
  const defList=db.prepare('SELECT data FROM item_definitions ORDER BY rowid');
  const addDef=db.prepare('INSERT OR IGNORE INTO item_definitions VALUES (?,?)');
  const setDef=db.prepare('UPDATE item_definitions SET data=? WHERE id=?');
  const deleteDef=db.prepare('DELETE FROM item_definitions WHERE id=?');
  const deletedIds=db.prepare('SELECT id FROM deleted_item_definitions');
  const rememberDelete=db.prepare('INSERT OR IGNORE INTO deleted_item_definitions VALUES (?)');
  const player=db.prepare('SELECT data FROM player_inventories WHERE visitor=?');
  const book=createOrderBook(db);
  const allPlayers=db.prepare('SELECT visitor, data FROM player_inventories');
  const store=db.prepare('INSERT INTO player_inventories VALUES (?,?) ON CONFLICT(visitor) DO UPDATE SET data=excluded.data');
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {const result=fn();db.exec('COMMIT');return result;}
    catch(error){db.exec('ROLLBACK');throw error;}
  }
  const definitions=()=>defList.all().map(row=>{
    const item=JSON.parse(row.data);
    const reference=referenceLayouts.get(item.id);
    if (reference && item.grid?.pattern && !item.grid.layout
      && item.grid.columns===reference.columns && item.grid.pattern.join('|')===reference.pattern.join('|')) {
      item.grid.layout=reference.layout;
    }
    return {...item,image:item.image || iconFor(item.type)};
  });
  const index=()=>new Map(definitions().map(item=>[item.id,item]));
  let instruments;
  let instrumentIds;
  let rotation=0;
  let activeAfter='';
  let marketSnapshot;
  function refreshInstruments() {
    instruments=new Map(marketCatalog(definitions()).map(item=>[item.id,item]));
    instrumentIds=[...instruments.keys()];
    book.sync(instruments.values(),now());
    marketSnapshot=null;
  }
  transaction(()=>{
    const deleted=new Set(deletedIds.all().map(row=>row.id));
    for (const item of [...referenceItems,...expansionTemplates]) {
      if (!isWarehouseItem(item.type)&&!retired.has(item.id)&&!deleted.has(item.id)) addDef.run(item.id,JSON.stringify(item));
    }
    if (!readSetting.get('main-warehouse-migration')) {
      const defs=index();
      const removed=new Set([...defs.values()].filter(item=>isWarehouseItem(item.type)).map(item=>item.id));
      removed.add('warehouse-standard');
      removed.add('warehouse-large');
      for (const item of defs.values()) {
        if (item.type==='expansion' && !item.allowedTypes) {
          item.allowedTypes=transferTypes.filter(type=>type!=='expansion');
          setDef.run(JSON.stringify(item),item.id);
        }
      }
      for (const row of allPlayers.all()) {
        const state=JSON.parse(row.data);
        const next=mergeMainStorage(state,defs,removed);
        if (JSON.stringify(state.items)!==JSON.stringify(next.items) || state.warehouseOrder
          || JSON.stringify(state.warehouseUpgrades)!==JSON.stringify(next.warehouseUpgrades)) {
          store.run(row.visitor,JSON.stringify({...next,revision:state.revision+1}));
        }
      }
      for (const id of removed) deleteDef.run(id);
      writeSetting.run('main-warehouse-migration','1');
    }
    refreshInstruments();
  });
  function entry(visitor, initialize=true) {
    const row=player.get(visitor);
    if (row) return {balance:startingCoins,trades:[],...JSON.parse(row.data)};
    const state={revision:0,items:[],balance:startingCoins,trades:[]};
    if (initialize) store.run(visitor,JSON.stringify(state));
    return state;
  }
  function payload(state,visitor) {
    const items=definitions();
    const warehouses=storageWarehouses(state.items,new Map(items.map(item=>[item.id,item])));
    return {definitions:items,state,warehouses,expansionSlots:unlockedExpansionSlots(state),listings:book.listings(visitor),listingLimit,secureAllowed:transferRules().secureAllowed,itemActions:itemActions(),...style(),
      carried:state.items.filter(item=>wornSlots.includes(item.at.slot)||carriedAreas.includes(item.at.area))};
  }
  const sellStep=()=>JSON.parse(readSetting.get('market-sell-step')?.data ?? '5');
  function record(state,kind,item,quantity,total,time) {
    state.trades=[{kind,item:item.id,name:item.name,image:item.image,quantity,total,time},...state.trades].slice(0,80);
  }
  function putAway(state,defs,units) {
    const stored=[...state.items];
    const warehouses=storageWarehouses(state.items,defs);
    const getGrid=inventoryGrid(state.warehouseUpgrades);
    for (const unit of units) {
      let at;
      for (const area of Object.keys(warehouses)) {
        if (!canPlaceInArea(defs.get(unit.item),area,undefined,null,warehouses)) continue;
        at=firstFree(stored,defs,unit,area,false,getGrid) ?? firstFree(stored,defs,unit,area,true,getGrid);
        if (at) break;
      }
      if (!at) throw new Error('仓库空间不足。');
      stored.push({...unit,at});
    }
    return stored;
  }
  function settle(item,result,time,accounts) {
    for (const {offer,count} of result.fills) {
      if (!offer.visitor) continue;
      const seller=accounts.get(offer.visitor) ?? entry(offer.visitor);
      const total=offer.price*count;
      if (!Number.isSafeInteger(seller.balance+total)) throw new Error('交易金额超出上限。');
      seller.balance+=total;
      record(seller,'sell',item,count,total,time);
      accounts.set(offer.visitor,seller);
    }
    book.consume(item,result);
  }
  function marketAction(visitor,state,defs,action) {
    const item=instruments.get(action.item);
    if (!item) throw new Error('该物品无法在交易行交易。');
    if (action.kind==='marketCancel') {
      const units=book.unlist(visitor,item.id);
      if (!units.length) throw new Error('当前挂单已成交或撤回。');
      state.items=putAway(state,defs,units);
      return ()=>book.remove(visitor,item.id);
    }
    const {quantity}=action;
    if (!Number.isInteger(quantity) || quantity<1 || quantity>marketOrderLimit) throw new Error('交易数量无效。');
    if (action.kind==='marketSell') {
      const price=action.price;
      const {min,max}=priceBounds(item.referenceValue ?? item.value);
      if (!Number.isSafeInteger(price) || price<min || price>max) throw new Error('单价应在 '+min+'–'+max+' '+currencyName+'之间。');
      const listings=book.listings(visitor);
      if (listings.length>=listingLimit&&!listings.some(row=>row.item===item.id)) throw new Error('五个上架格均已占用。');
      const units=state.items.filter(unit=>unit.item===item.id&&isStorageArea(unit.at.area)&&!isBound(unit)
        && (action.id==null || unit.id===action.id)).slice(0,quantity);
      if (units.length<quantity) throw new Error('仓库内的可售数量不足。');
      const listed=new Set(units.map(unit=>unit.id));
      state.items=state.items.filter(unit=>!listed.has(unit.id));
      return ()=>book.add(visitor,item.id,price,units);
    }
    const result=book.plan(item,quantity);
    if (result.quantity!==quantity || action.total!==result.total) return {quote:book.quote(item,sellStep())};
    if (state.balance<result.total) throw new Error(currencyName+'不足。');
    const purchased=result.fills.flatMap(fill=>fill.units ?? Array.from({length:fill.count},()=>({id:randomUUID(),item:item.id})));
    state.items=putAway(state,defs,purchased.map(unit=>({...unit,bound:true})));
    state.balance-=result.total;
    record(state,'buy',item,quantity,result.total,now());
    return ()=>{
      const accounts=new Map([[visitor,state]]);
      settle(item,result,now(),accounts);
      accounts.delete(visitor);
      for (const [owner,seller] of accounts) store.run(owner,JSON.stringify({...seller,revision:seller.revision+1}));
    };
  }
  function sellToAgency(state,defs,id) {
    const unit=state.items.find(entry=>entry.id===id);
    if (!unit) throw new Error('该物品已不在库存中。');
    const item=defs.get(unit.item);
    if (!itemActions()[item.type].includes('sell')) throw new Error('该类型物品的仓库出售动作已关闭。');
    if (unit.at.slot && state.items.some(entry=>entry.at.area===unit.at.slot)) {
      throw new Error('请先清空容器里的物品。');
    }
    const balance=state.balance+item.value;
    if (!Number.isSafeInteger(balance)) throw new Error('出售后余额会超出上限。');
    state.items=state.items.filter(entry=>entry!==unit);
    state.balance=balance;
    record(state,'agencySell',item,1,item.value,now());
  }
  return {
    definitions,
    style,
    transferRules,
    // Quest rewards pass the highest unlocked slot. Retried rewards never grant an extra slot.
    unlockExpansionSlot(visitor,slot) {
      number(slot,1,maxExpansionSlots,'扩容槽编号无效。');
      return transaction(()=>{
        const state=entry(visitor);
        if (expansionSlotCount(state)<slot) {
          state.expansionSlotCount=slot;
          state.revision++;
          store.run(visitor,JSON.stringify(state));
        }
        return unlockedExpansionSlots(state);
      });
    },
    saveTransferRules(input) {
      const {priorities,secureAllowed}=input ?? {};
      if (!Array.isArray(secureAllowed)||new Set(secureAllowed).size!==secureAllowed.length||secureAllowed.some(type=>!transferTypes.includes(type))) {
        return {status:400,error:'安全箱允许类型无效。'};
      }
      for (const type of transferTypes) {
        const order=priorities?.[type];
        if (!Array.isArray(order)||new Set(order).size!==carriedAreas.length||order.length!==carriedAreas.length||order.some(area=>!carriedAreas.includes(area))) {
          return {status:400,error:types[type].label+'的转移顺序必须包含四个不同的容器。'};
        }
      }
      const rules={priorities:Object.fromEntries(transferTypes.map(type=>[type,priorities[type]])),secureAllowed};
      writeSetting.run('transfer-rules',JSON.stringify(rules));
      return {status:200,...rules};
    },
    balance(visitor) {return JSON.parse(player.get(visitor)?.data ?? '{}').balance ?? startingCoins;},
    // 新账户（游客与正式）余额从 0 起步，哈皮币改由系统邮件的附件发放。
    seedNewAccount(visitor) {
      if (player.get(visitor)) return;
      store.run(visitor,JSON.stringify({revision:0,items:[],balance:0,trades:[]}));
    },
    accountAssets(visitor, defs) {
      const state=entry(visitor,false);
      const counts=new Map();
      for (const unit of state.items) counts.set(unit.item,(counts.get(unit.item) ?? 0)+1);
      const items=[...counts].map(([id,quantity])=>{
        const definition=defs.get(id);
        return {id,name:definition?.name ?? id,quantity,value:definition?.value ?? 0};
      });
      const listings=book.listings(visitor).map(row=>({
        ...row,name:defs.get(row.item)?.name ?? row.item,value:defs.get(row.item)?.value ?? 0
      }));
      const warehouseValue=items.reduce((total,item)=>total+item.value*item.quantity,0);
      const listingValue=listings.reduce((total,item)=>total+item.value*item.quantity,0);
      return {balance:state.balance,warehouseValue,listingValue,totalAssets:state.balance+warehouseValue+listingValue,
        itemCount:state.items.length,items,listings,trades:state.trades};
    },
    // The caller updates the owning mail record in the same SQLite transaction.
    grantMailAttachment(visitor, coins, items) {
      const state=entry(visitor,false);
      const balance=state.balance+coins;
      if (!Number.isSafeInteger(balance)) return {error:'领取后余额会超出上限。'};
      if (items.length) {
        const defs=index();
        if (items.some(item=>!defs.has(item.id))) return {error:'附件中的物品已下架，请联系管理员。'};
        const units=items.flatMap(item=>Array.from({length:item.quantity},()=>({id:randomUUID(),item:item.id,bound:true})));
        try {
          state.items=putAway(state,defs,units);
        } catch (error) {
          return {error:error.message+' 请腾出空间后再领取。'};
        }
      }
      store.run(visitor,JSON.stringify({...state,balance,revision:state.revision+1}));
      return {balance};
    },
    market(itemId) {
      if (itemId!==null) {
        const item=instruments.get(itemId);
        return item ? {status:200,quote:book.quote(item,sellStep())} : {status:404,error:'找不到该物品的行情。'};
      }
      if (!marketSnapshot || now()-marketSnapshot.time>=1000) marketSnapshot={time:now(),prices:book.catalog(instruments.values())};
      return {status:200,prices:marketSnapshot.prices};
    },
    marketAccount(visitor) {
      const row=player.get(visitor);
      return {revision:row ? JSON.parse(row.data).revision : 0,listings:book.listings(visitor),listingLimit};
    },
    marketSettings() {return {stepPercent:sellStep()};},
    itemActionSettings() {return {actions:itemActions()};},
    saveItemActionSettings(input) {
      const actions=input?.actions;
      if (!actions || Object.keys(actions).length!==transferTypes.length || transferTypes.some(type=>{
        const entries=actions[type];
        return !Array.isArray(entries) || new Set(entries).size!==entries.length
          || entries.some(id=>!defaultItemActions[type].includes(id));
      })) return {status:400,error:'请为每种物品类型提供有效的右键菜单动作。'};
      writeSetting.run('item-actions',JSON.stringify(actions));
      return {status:200,actions};
    },
    saveMarketSettings(input) {
      const step=input?.stepPercent;
      if (!Number.isInteger(step)||step<1||step>50) return {status:400,error:'单价步进应为 1–50% 的整数。'};
      writeSetting.run('market-sell-step',String(step));
      return {status:200,stepPercent:step};
    },
    marketTick() {
      const hot=book.active(activeAfter,8);
      if (hot.length<8) hot.push(...book.active('',8-hot.length));
      activeAfter=hot.at(-1) ?? '';
      const picks=new Set(hot);
      for (let index=0;index<Math.min(12,instrumentIds.length);index++) {
        rotation%=instrumentIds.length;
        picks.add(instrumentIds[rotation++]);
      }
      return transaction(()=>{
        const time=now();
        const accounts=new Map();
        for (const id of picks) {
          const item=instruments.get(id);
          if (!item) continue;
          const fills=book.simulate(item,time,random);
          if (fills?.quantity) settle(item,fills,time,accounts);
        }
        for (const [owner,state] of accounts) store.run(owner,JSON.stringify({...state,revision:state.revision+1}));
        return picks.size;
      });
    },
    saveColors(input) {
      if (!input || Object.keys(defaultQualityColors).some(key=>!isColor(input[key]))) {
        return {status:400,error:'请为 1–6 级和武器分别填写有效的 RGBA 颜色。'};
      }
      const gap=input.containerGap ?? containerGap();
      if (!Number.isInteger(gap)||gap<0||gap>20) return {status:400,error:'分区间距应为 0–20 像素的整数。'};
      const tileGap=input.itemGap===undefined ? itemGap() : input.itemGap;
      if (!Number.isInteger(tileGap)||tileGap<0||tileGap>20) return {status:400,error:'物品格间距应为 0–20 像素的整数。'};
      const mobileTileGap=input.mobileItemGap===undefined ? mobileItemGap() : input.mobileItemGap;
      if (!Number.isInteger(mobileTileGap)||mobileTileGap<0||mobileTileGap>20) return {status:400,error:'手机端物品格间距应为 0–20 像素的整数。'};
      const hover=input.itemHover===undefined ? itemHover() : input.itemHover;
      const {brightness,borderWidth}=hover ?? {};
      if (!Number.isFinite(brightness) || brightness<1 || brightness>3) {
        return {status:400,error:'物品悬浮亮度应为 1–3 倍。'};
      }
      if (!Number.isInteger(borderWidth) || borderWidth<1 || borderWidth>6) {
        return {status:400,error:'物品悬浮描边应为 1–6 像素的整数。'};
      }
      const palette=Object.fromEntries(Object.keys(defaultQualityColors).map(key=>[key,hex8(input[key])]));
      transaction(()=>{
        writeSetting.run(paletteKey,JSON.stringify(palette));
        writeSetting.run('container-gap',JSON.stringify(gap));
        writeSetting.run('item-gap',JSON.stringify(tileGap));
        writeSetting.run('mobile-item-gap',JSON.stringify(mobileTileGap));
        writeSetting.run('item-hover',JSON.stringify({brightness,borderWidth}));
      });
      return {status:200,...style()};
    },
    raidBegin(visitor,raid) {
      return transaction(()=>{const lock=raidLock.get(visitor);if(lock)throw Error('已有进行中的行动');const state=entry(visitor);db.prepare('INSERT INTO raid_inventory_locks VALUES (?,?)').run(visitor,raid);return payload(state,visitor).carried;});
    },
    raidFinish(visitor,raid,items) {
      return transaction(()=>{if(db.prepare('SELECT 1 FROM raid_inventory_receipts WHERE visitor=? AND raid=?').get(visitor,raid))return;
        if(raidLock.get(visitor)?.raid!==raid)throw Error('对局库存锁不匹配');
        const state=entry(visitor);state.items=state.items.filter(i=>!wornSlots.includes(i.at.slot)&&!carriedAreas.includes(i.at.area));state.items.push(...items);state.revision++;
        store.run(visitor,JSON.stringify(state));db.prepare('INSERT INTO raid_inventory_receipts VALUES (?,?)').run(visitor,raid);db.prepare('DELETE FROM raid_inventory_locks WHERE visitor=?').run(visitor);
      });
    },
    raidLocked(visitor){return !!raidLock.get(visitor);},
    raidPayload(visitor,items,grid,label,revision) {const state=entry(visitor);const p=payload({...state,items,revision},visitor);return {...p,raid:true,containerGrid:grid,warehouses:{main:{label,grid}},expansionSlots:[]};},
    read(visitor) {return transaction(()=>payload(entry(visitor),visitor));},
    act(visitor,action,{secureAutoValue,warehouseSort}={}) {
      if(raidLock.get(visitor))return {status:409,error:'行动期间不能修改大厅库存'};
      return transaction(()=>{
        const state=entry(visitor);
        if (!action || action.revision!==state.revision) return {status:409,error:'库存已变化，请重新操作。',...payload(state,visitor)};
        const defs=index();
        const rules=transferRules();
        const warehouses=storageWarehouses(state.items,defs);
        const outsideAreas=Object.keys(warehouses);
        const getGrid=inventoryGrid(state.warehouseUpgrades);
        let marketTrade;
        let itemAction;
        try {
          if (action.kind==='move') relocate(state.items,defs,action,rules.secureAllowed,{getGrid,warehouses});
          else if (['equip','transfer','quickUse'].includes(action.kind)) {
            itemAction=createInventoryActions({rules,secureAutoValue,getGrid,warehouses,outsideAreas,preferredArea:action.area})[action.kind](state.items,defs,action.id);
          }
          else if (action.kind==='sortWarehouse') {
            state.items=sortWarehouses(state.items,defs,warehouses,getGrid,warehouseSort);
          }
          else if (action.kind==='upgradeWarehouse') {
            const {area}=action;
            if (area!==mainWarehouse) throw new Error('只有主仓库可以升级。');
            if (getGrid(state.items,defs,area).rows>=warehouseMaxRows) throw new Error('该仓库已升至上限。');
            const upgrades=state.warehouseUpgrades ?? {};
            state.warehouseUpgrades={...upgrades,[area]:(upgrades[area] ?? 0)+1};
          }
          else if (action.kind==='downgradeWarehouse') {
            const level=state.warehouseUpgrades?.main ?? 0;
            if (!level) throw new Error('主仓库已是最低等级。');
            const upgrades={...state.warehouseUpgrades,main:level-1};
            if (!validInventory(state.items,defs,inventoryGrid(upgrades))) throw new Error('请先清空主仓库底部 3 行。');
            state.warehouseUpgrades=upgrades;
          }
          else if (['installExpansion','uninstallExpansion','moveExpansion','replaceExpansion'].includes(action.kind)) {
            editExpansion(state,defs,action,warehouses,getGrid);
          }
          else if (action.kind==='storeInWarehouse') {
            const item=state.items.find(unit=>unit.id===action.id);
            const {area}=action;
            if (!item || !Object.hasOwn(warehouses,area)) throw new Error('请选择有效的物品和仓库。');
            if (!canPlaceInArea(defs.get(item.item),area,rules.secureAllowed,item.at,warehouses)) {
              throw new Error('该扩容箱不接收这种物品。');
            }
            const rotated=typeof action.rotated==='boolean' ? action.rotated : !!item.at.rotated;
            const at=firstFree(state.items,defs,item,area,rotated,getGrid) ?? firstFree(state.items,defs,item,area,!rotated,getGrid);
            if (!at) throw new Error('目标仓库没有足够空间。');
            relocate(state.items,defs,{id:item.id,...at},rules.secureAllowed,{getGrid,warehouses});
          }
          else if (action.kind==='agencySell') sellToAgency(state,defs,action.id);
          else if (['marketBuy','marketSell','marketCancel'].includes(action.kind)) marketTrade=marketAction(visitor,state,defs,action);
          else throw new Error('无效的库存操作。');
        } catch(error) {return {status:400,error:error.message};}
        if (marketTrade?.quote) return {status:409,error:'行情已更新，请确认新价格。',quote:marketTrade.quote,...payload(state,visitor)};
        if (typeof marketTrade==='function') {
          marketTrade();
          marketSnapshot=null;
        }
        state.revision++;
        store.run(visitor,JSON.stringify(state));
        return {status:200,...payload(state,visitor),...(itemAction ? {itemAction} : {})};
      });
    },
    save(input,id) {
      return transaction(()=>{
        const defs=index();
        if (id && !defs.has(id)) return {status:404,error:'物品不存在。'};
        try {
          const item=definition(input,id || randomUUID());
          if (id && defs.get(id)?.source) item.source=defs.get(id).source;
          if (id && item.type!==defs.get(id).type && book.hasListings(id)) throw new Error('该物品有在售挂单，不能修改类型。');
          defs.set(item.id,item);
          if (id && allPlayers.all().some(({data})=>{
            const state=JSON.parse(data);
            const warehouses=storageWarehouses(state.items,defs);
            return !validInventory(state.items,defs,inventoryGrid(state.warehouseUpgrades))
              || state.items.some(unit=>isExpansionSlot(unit.at.area)
                && !canPlaceInArea(defs.get(unit.item),unit.at.area,undefined,null,warehouses));
          })) {
            throw new Error('该修改会令现有库存格子冲突，请先移动受影响的物品。');
          }
          if (id) setDef.run(JSON.stringify(item),id);
          else addDef.run(item.id,JSON.stringify(item));
          refreshInstruments();
          return {status:200,item};
        } catch(error) {return {status:400,error:error.message};}
      });
    },
    remove(id) {
      return transaction(()=>{
        if (!index().has(id)) return {status:404,error:'物品不存在。'};
        if (book.hasListings(id) || allPlayers.all().some(({data})=>JSON.parse(data).items.some(item=>item.item===id))) {
          return {status:409,error:'玩家库存或交易行挂单正在使用该物品，无法删除。'};
        }
        rememberDelete.run(id);
        deleteDef.run(id);
        refreshInstruments();
        return {status:200,id};
      });
    },
    import(items) {
      if (!Array.isArray(items) || !items.length || items.length>2000) return {status:400,error:'请提供 1–2000 条物品记录的 JSON 数组。'};
      return transaction(()=>{
        let normalized;
        try {normalized=items.map((item,i)=>{try{return definition(item,randomUUID());}catch(e){throw new Error('第 '+(i+1)+' 项：'+e.message);}});}
        catch(error) {return {status:400,error:error.message};}
        for (const item of normalized) addDef.run(item.id,JSON.stringify(item));
        refreshInstruments();
        return {status:200,count:normalized.length};
      });
    }
  };
}
