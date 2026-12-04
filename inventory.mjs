import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import {
  types, slots, shape, fits, firstFree, getArea, itemSize, wornSlots, carriedAreas, storedAreas,
  defaultQualityColors, defaultContainerGap, defaultItemGap, defaultItemHover, defaultTransferRules,
  transferTypes, marketOrderLimit, currencyName, isWeapon, relocate, validInventory
} from './public/inventory-model.js';
import {createOrderBook,listingLimit,marketCatalog,priceBounds} from './market.mjs';
import {createInventoryActions} from './inventory-actions.mjs';

const basicWarehouse = {
  id:'warehouse-standard', name:'基础仓库', type:'warehouse', width:2, height:2, value:0,
  image:'', grid:{columns:9,rows:72}, attributes:{}
};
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
  return {
    id,name:input.name.trim(),type,
    width:number(input.width,1,9,'物品横向尺寸为 1–9 格。'),
    height:number(input.height,1,12,'物品纵向尺寸为 1–12 格。'),
    value:number(input.value,0,1000000000,'物品估值超出范围。'),
    image, attributes, grid:shape(type,input.grid),
    ...(!isWeapon(type) && input.grade!=null ? {grade:number(input.grade,1,6,'物品品质为 1–6 级。')} : {})
  };
}

function initialInventory() {
  return {revision:0,items:[{id:randomUUID(),item:basicWarehouse.id,at:{slot:'warehouse'}}]};
}

function cleanExamples(state, definitions) {
  const previous = state.items;
  const items = previous.filter(item=>!retired.has(item.item));
  if (!items.some(item=>item.at.slot==='warehouse')) {
    const base = items.find(item=>item.item===basicWarehouse.id);
    if (base) base.at={slot:'warehouse'};
    else items.push(initialInventory().items[0]);
  }
  const displaced = items.filter(item=>item.at.area&&!fits(items,definitions,item,item.at));
  if (items.length===previous.length && !previous.some(item=>retired.has(item.item)) && !displaced.length) return null;
  const moving = new Set(displaced.map(item=>item.id));
  const placed = items.filter(item=>!moving.has(item.id));
  for (const item of displaced) {
    const target = firstFree(placed,definitions,item,'warehouse');
    if (!target) throw new Error('基础仓库空间不足，无法迁移已有物品。');
    item.at=target;
    placed.push(item);
  }
  return {...state,revision:state.revision+1,items:placed};
}

const warehouseTypeOrder=new Map(Object.keys(types).map((type,index)=>[type,index]));
const warehouseNames=new Intl.Collator('zh-CN',{numeric:true});

function packWarehouse(entries,grid,turnFirst) {
  const occupied=new Uint16Array(grid.rows);
  const locations=new Map();
  for (const {item,definition} of entries) {
    const current=!!item.at.rotated;
    const preferred=turnFirst ? !current : current;
    const rotations=definition.width===definition.height ? [current] : [preferred,!preferred];
    const footprints=rotations.map(rotated=>{
      const [width,height]=itemSize(definition,rotated);
      return {width,height,rotated,mask:(1<<width)-1};
    });
    let target;
    search: for (let y=0;y<grid.rows;y++) {
      for (let x=0;x<grid.columns;x++) {
        for (const {width,height,rotated,mask} of footprints) {
          if (x+width>grid.columns || y+height>grid.rows) continue;
          const columns=mask<<x;
          const rows=occupied.subarray(y,y+height);
          if (rows.some(row=>row&columns)) continue;
          for (let row=0;row<rows.length;row++) rows[row]|=columns;
          target={area:'warehouse',x,y,rotated};
          break search;
        }
      }
    }
    if (!target) return null;
    locations.set(item.id,target);
  }
  return locations;
}

function sortWarehouse(items,defs) {
  const grid=getArea(items,defs,'warehouse');
  if (!grid) throw new Error('基础仓库不存在。');
  const entries=items.filter(item=>item.at.area==='warehouse').map(item=>({item,definition:defs.get(item.item)}));
  entries.sort((a,b)=>warehouseTypeOrder.get(a.definition.type)-warehouseTypeOrder.get(b.definition.type)
    || b.definition.width*b.definition.height-a.definition.width*a.definition.height
    || warehouseNames.compare(a.definition.name,b.definition.name)
    || a.item.id.localeCompare(b.item.id));
  const locations=packWarehouse(entries,grid,false) ?? packWarehouse(entries,grid,true);
  if (!locations) throw new Error('仓库太满，无法按类型排齐。物品位置已保留。');
  const arranged=items.map(item=>locations.has(item.id) ? {...item,at:locations.get(item.id)} : item);
  if (!validInventory(arranged,defs)) throw new Error('无法整理仓库，请刷新后重试。');
  return arranged;
}

export function createInventory(db,{startingCoins=12400,now=Date.now,random=Math.random}={}) {
  db.exec(`CREATE TABLE IF NOT EXISTS item_definitions (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS player_inventories (visitor TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS inventory_settings (key TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS market_depth (item TEXT PRIMARY KEY, version TEXT NOT NULL, consumed INTEGER NOT NULL)`);
  const paletteKey='quality-colors';
  const readSetting=db.prepare('SELECT data FROM inventory_settings WHERE key=?');
  const writeSetting=db.prepare('INSERT INTO inventory_settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data');
  const colors=()=>{
    const stored=JSON.parse(readSetting.get(paletteKey)?.data ?? '{}');
    return Object.fromEntries(Object.entries(defaultQualityColors).map(([key,fallback])=>[key,hex8(stored[key]) ?? fallback]));
  };
  const containerGap=()=>JSON.parse(readSetting.get('container-gap')?.data ?? JSON.stringify(defaultContainerGap));
  const itemGap=()=>JSON.parse(readSetting.get('item-gap')?.data ?? JSON.stringify(defaultItemGap));
  const itemHover=()=>({...defaultItemHover,...JSON.parse(readSetting.get('item-hover')?.data ?? '{}')});
  const transferRules=()=>JSON.parse(readSetting.get('transfer-rules')?.data ?? 'null') ?? defaultTransferRules;
  const style=()=>({colors:colors(),containerGap:containerGap(),itemGap:itemGap(),itemHover:itemHover()});
  const defList=db.prepare('SELECT data FROM item_definitions ORDER BY rowid');
  const addDef=db.prepare('INSERT OR IGNORE INTO item_definitions VALUES (?,?)');
  const setDef=db.prepare('UPDATE item_definitions SET data=? WHERE id=?');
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
    for (const item of [basicWarehouse,...referenceItems]) addDef.run(item.id,JSON.stringify(item));
    const remove=db.prepare('DELETE FROM item_definitions WHERE id=?');
    if (definitions().some(item=>retired.has(item.id))) {
      setDef.run(JSON.stringify(basicWarehouse),basicWarehouse.id);
      const defs=index();
      for (const row of allPlayers.all()) {
        const state=cleanExamples(JSON.parse(row.data),defs);
        if (state) store.run(row.visitor,JSON.stringify(state));
      }
      for (const id of retired) remove.run(id);
    }
    refreshInstruments();
  });
  function entry(visitor) {
    const row=player.get(visitor);
    if (row) return {balance:startingCoins,trades:[],...JSON.parse(row.data)};
    const state={...initialInventory(),balance:startingCoins,trades:[]};
    store.run(visitor,JSON.stringify(state));
    return state;
  }
  function payload(state,visitor) {
    return {definitions:definitions(),state,listings:book.listings(visitor),listingLimit,secureAllowed:transferRules().secureAllowed,...style(),
      carried:state.items.filter(item=>wornSlots.includes(item.at.slot)||carriedAreas.includes(item.at.area))};
  }
  const sellStep=()=>JSON.parse(readSetting.get('market-sell-step')?.data ?? '5');
  function record(state,kind,item,quantity,total,time) {
    state.trades=[{kind,item:item.id,name:item.name,image:item.image,quantity,total,time},...state.trades].slice(0,80);
  }
  function putAway(items,defs,units) {
    const stored=[...items];
    for (const unit of units) {
      let at;
      for (const area of storedAreas) {
        at=firstFree(stored,defs,unit,area) ?? firstFree(stored,defs,unit,area,true);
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
      state.items=putAway(state.items,defs,units);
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
      const units=state.items.filter(unit=>unit.item===item.id&&storedAreas.includes(unit.at.area)).slice(0,quantity);
      if (units.length<quantity) throw new Error('仓库内的可售数量不足。');
      const listed=new Set(units.map(unit=>unit.id));
      state.items=state.items.filter(unit=>!listed.has(unit.id));
      return ()=>book.add(visitor,item.id,price,units);
    }
    const result=book.plan(item,quantity);
    if (result.quantity!==quantity || action.total!==result.total) return {quote:book.quote(item,sellStep())};
    if (state.balance<result.total) throw new Error(currencyName+'不足。');
    state.items=putAway(state.items,defs,result.fills.flatMap(fill=>fill.units ?? Array.from({length:fill.count},()=>({id:randomUUID(),item:item.id}))));
    state.balance-=result.total;
    record(state,'buy',item,quantity,result.total,now());
    return ()=>{
      const accounts=new Map([[visitor,state]]);
      settle(item,result,now(),accounts);
      accounts.delete(visitor);
      for (const [owner,seller] of accounts) store.run(owner,JSON.stringify({...seller,revision:seller.revision+1}));
    };
  }
  return {
    definitions,
    style,
    transferRules,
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
        writeSetting.run('item-hover',JSON.stringify({brightness,borderWidth}));
      });
      return {status:200,...style()};
    },
    read(visitor) {return transaction(()=>payload(entry(visitor),visitor));},
    act(visitor,action,{secureAutoValue}={}) {
      return transaction(()=>{
        const state=entry(visitor);
        if (!action || action.revision!==state.revision) return {status:409,error:'库存已变化，请重新操作。',...payload(state,visitor)};
        const defs=index();
        const rules=transferRules();
        let marketTrade;
        let itemAction;
        try {
          if (action.kind==='move') relocate(state.items,defs,action,rules.secureAllowed);
          else if (['equip','transfer','quickUse'].includes(action.kind)) {
            itemAction=createInventoryActions({rules,secureAutoValue})[action.kind](state.items,defs,action.id);
          }
          else if (action.kind==='sortWarehouse') state.items=sortWarehouse(state.items,defs);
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
          if (id===basicWarehouse.id && (item.type!=='warehouse' || item.grid.rows!==72 || item.grid.pattern)) {
            throw new Error('基础仓库需保留完整的 9×72 格。');
          }
          defs.set(item.id,item);
          if (!validInventory(initialInventory().items,defs) || allPlayers.all().some(row=>!validInventory(JSON.parse(row.data).items,defs))) {
            throw new Error('该修改会令现有库存格子冲突，请先移动受影响的物品。');
          }
          if (id) setDef.run(JSON.stringify(item),id);
          else addDef.run(item.id,JSON.stringify(item));
          refreshInstruments();
          return {status:200,item};
        } catch(error) {return {status:400,error:error.message};}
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
