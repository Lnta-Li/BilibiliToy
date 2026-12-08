export const types = {
  rifle:{label:'主武器',fields:{attack:'攻击力',durability:'耐久上限'}},
  sidearm:{label:'副武器',fields:{attack:'攻击力',durability:'耐久上限'}},
  melee:{label:'近战武器',fields:{attack:'攻击力'}},
  helmet:{label:'头盔',fields:{protection:'防护等级',durability:'耐久上限'}},
  armor:{label:'护甲',fields:{protection:'防护等级',durability:'耐久上限'}},
  rig:{label:'胸挂',container:true},
  backpack:{label:'背包',container:true},
  secure:{label:'安全箱',container:true},
  expansion:{label:'扩容仓库',container:true},
  medicine:{label:'药品',fields:{health:'生命恢复',stamina:'体力恢复',uses:'使用次数'}},
  ammunition:{label:'弹药',fields:{damage:'伤害',penetration:'穿透',count:'每盒数量'}},
  attachment:{label:'配件',fields:{handling:'操控修正',stability:'稳定修正'}},
  supply:{label:'补给',fields:{stamina:'体力恢复',uses:'使用次数'}},
  key:{label:'钥匙',fields:{durability:'可用次数'}},
  repair:{label:'维修套件',fields:{repairPoints:'维修点数',uses:'使用次数'}},
  mandel:{label:'曼德尔道具'},
  collectible:{label:'收集品'}
};
export const qualities = [
  ['1','1 级 · 灰','rgba(60, 60, 60, 0.8)'],['2','2 级 · 绿','rgba(20, 35, 31, 0.8)'],
  ['3','3 级 · 蓝','rgba(30, 47, 60, 0.8)'],['4','4 级 · 紫','rgba(42, 41, 56, 0.8)'],
  ['5','5 级 · 金','rgba(57, 45, 35, 0.8)'],['6','6 级 · 红','rgba(68, 36, 39, 0.8)'],
  ['7','7 级 · 炫彩','rgba(67, 66, 81, 0.8)'],['weapon','武器 · 白','rgba(60, 60, 60, 0.8)']
];
export const defaultQualityColors = Object.fromEntries(qualities.map(([id,,color])=>[id,color]));
/* 品质描边/文字色，与仓库格子的 --quality-ink 一致。 */
export const qualityInk = {1:'#C4C4C2',2:'#2ACA96',3:'#589FDC',4:'#9A71DC',5:'#D0814D',6:'#DA5758',7:'#656ADC'};
/* 品质底色：纯色 + 一层斜向高光，7 级炫彩额外叠一层彩色渐变。 */
export function qualityBackground(quality,color) {
  return quality==='7'
    ? 'linear-gradient(135deg, #9c79db42, transparent 42%, #60c6bd33), '+color
    : 'linear-gradient(155deg, #ffffff0c, transparent 48%, #00000036), '+color;
}
/* 把品质色写进 CSS 变量，供邮件附件、领取弹窗等复用；没有品质时保持调用方自己的底色。 */
export function applyQuality(node,quality,colors) {
  if (!quality) return;
  const color=colors?.[quality] ?? defaultQualityColors[quality];
  if (!color) return;
  node.dataset.quality=quality;
  node.style.setProperty('--quality-color',color);
  node.style.setProperty('--item-quality',qualityBackground(quality,color));
  node.style.setProperty('--quality-ink',quality==='weapon' ? '#C4C4C2' : (qualityInk[quality] ?? '#C4C4C2'));
}
export const defaultContainerGap = 5;
export const defaultItemGap = 3;
export const defaultMobileItemGap = 2;
export const defaultItemHover = {brightness:1.2,borderWidth:2};
export const marketOrderLimit = 20;
export const currencyName = '哈皮币';
const currencyNumber = new Intl.NumberFormat('zh-CN');
export function formatCoins(value) {
  return value >= 1_000_000 ? `${Math.floor(value / 1_000_000)}M` : currencyNumber.format(value);
}
const blockIds = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
export function isWeapon(type) {
  return type==='rifle'||type==='sidearm'||type==='melee';
}
export function qualityOf(item) {
  return isWeapon(item.type) ? 'weapon' : String(Math.max(1,Math.min(7,item.grade ?? item.source?.grade ?? 1)));
}
export const slots = {
  helmet:['头盔','helmet'], armor:['护甲','armor'], primary:['主武器 1','rifle'],
  secondary:['主武器 2','rifle'], sidearm:['副武器','sidearm'], melee:['近战武器','melee'],
  rig:['胸挂','rig'], backpack:['背包','backpack'], secure:['安全箱','secure'],
};
export const wornSlots = ['helmet','armor','primary','secondary','sidearm','melee','rig','backpack','secure'];
export const itemActionLabels={install:'安装',equip:'装备',transfer:'转移',sell:'出售'};
export const defaultItemActions=Object.fromEntries(Object.keys(types).map(type=>[type,[
  ...(type==='expansion' ? ['install'] : []),
  ...(wornSlots.some(slot=>slots[slot][1]===type) ? ['equip'] : []),
  'transfer','sell'
]]));
// Existing stock has no instance-level acquisition source. Gameplay loot must explicitly set bound:false.
export const isBound=unit=>unit.bound!==false;
export const carriedAreas = ['rig','pockets','backpack','secure'];
export const isWarehouseItem = type => type==='warehouse';
export const mainWarehouse='main';
export const maxExpansionSlots=24;
export const expansionSlot=number=>`expansion-${number}`;
export const isExpansionSlot=area=>typeof area==='string' && /^expansion-[1-9]\d*$/.test(area)
  && Number(area.slice('expansion-'.length))<=maxExpansionSlots;
export const isStorageArea=area=>area===mainWarehouse||isExpansionSlot(area);
export const defaultWarehouses={main:{label:'主仓库',grid:{columns:9,rows:12}}};
export const warehouseUpgradeRows=3;
export const warehouseMaxRows=120;

export function storageWarehouses(items,defs) {
  const warehouses={...defaultWarehouses};
  for (const {at,item,id} of items) {
    if (!isExpansionSlot(at.slot)) continue;
    const definition=defs.get(item);
    if (definition?.type!=='expansion') continue;
    warehouses[at.slot]={id,label:definition.name,grid:definition.grid,allowed:definition.allowedTypes};
  }
  return warehouses;
}

export function inventoryGrid(upgrades={}) {
  return (items,defs,area)=>{
    if (area===mainWarehouse) {
      const {columns,rows}=defaultWarehouses.main.grid;
      return {columns,rows:rows+(upgrades.main ?? 0)*warehouseUpgradeRows};
    }
    return getArea(items,defs,area);
  };
}
export const pockets = {columns:5,rows:1,pattern:['ABCDE']};
export const defaultSecureAutoValue = 15000;
export const transferTypes=Object.keys(types);
export const warehouseSortGroups={
  weapon:'武器',
  equipment:'装备',
  ammunition:'弹药',
  attachment:'配件',
  consumable:'消耗品',
  collectible:'收集品',
  other:'其他'
};
const warehouseGroupsByType=new Map([
  ['helmet','equipment'],['armor','equipment'],['rig','equipment'],['backpack','equipment'],
  ['ammunition','ammunition'],['attachment','attachment'],['collectible','collectible'],
  ['medicine','consumable'],['supply','consumable'],['repair','consumable']
]);
export function warehouseSortGroup(type) {
  return isWeapon(type) ? 'weapon' : warehouseGroupsByType.get(type) ?? 'other';
}
const warehouseGroupOrder=Object.keys(warehouseSortGroups);
export const defaultWarehouseSort={mode:'type',direction:'desc',order:warehouseGroupOrder,auto:false};
function matchesOrder(order,keys) {
  return order.length===keys.length && new Set(order).size===keys.length && order.every(key=>keys.includes(key));
}
export function isWarehouseSort(value) {
  return !!value && ['type','value'].includes(value.mode) && ['asc','desc'].includes(value.direction)
    && typeof value.auto==='boolean' && Array.isArray(value.order)
    && (matchesOrder(value.order,warehouseGroupOrder) || matchesOrder(value.order,transferTypes));
}
export function warehouseSortSettings(value) {
  if (!isWarehouseSort(value)) return defaultWarehouseSort;
  if (value.order.length===warehouseGroupOrder.length) return value;
  // A merged group inherits the position of its first subtype in the saved order.
  return {...value,order:[...new Set(value.order.map(warehouseSortGroup))]};
}

const itemUses={
  rifle:'可装备到主武器槽',sidearm:'可装备到副武器槽',melee:'可装备到近战武器槽',
  helmet:'可装备到头盔槽，为头部提供防护',armor:'可装备到护甲槽，为躯干提供防护',
  rig:'穿戴后可在胸挂格内存放物品',backpack:'装备后可在背包格内存放物品',
  secure:'装备后可存放符合安全箱规则的物品',
  medicine:'用于治疗或恢复战斗状态',ammunition:'为匹配口径的武器提供弹药',
  attachment:'用于装配到兼容的武器上',supply:'用于补充行动所需资源',
  key:'用于开启对应的锁闭区域',repair:'用于恢复防具耐久',
  mandel:'行动中使用的曼德尔道具',collectible:'可收纳或交易的战利品'
};

export function itemDescription(definition) {
  if (definition.description?.trim()) return definition.description.trim();
  const {name,type,source={},attributes={},grid}=definition;
  if (type==='expansion') {
    const capacity=grid.pattern ? grid.pattern.join('').replaceAll('.','').length : grid.columns*grid.rows;
    const allowed=definition.allowedTypes.map(key=>types[key].label).join('、');
    return name+'可在扩容箱管理中安装，提供 '+capacity+' 格空间，可存放'+allowed+'。';
  }
  const category=source.category || types[type].label;
  const facts=[];
  if (source.location) facts.push('适用地点为'+source.location);
  if (source.caliber) facts.push('口径为 '+source.caliber.replace(/^ammo/i,''));
  if (source.magazine) facts.push('弹匣容量为 '+source.magazine+' 发');
  if (attributes.protection) facts.push('防护等级为 '+attributes.protection+' 级');
  if (attributes.health) facts.push('生命恢复量为 '+attributes.health);
  if (attributes.stamina) facts.push('体力恢复量为 '+attributes.stamina);
  if (attributes.count) facts.push('每盒 '+attributes.count+' 发');
  return name+'属于'+category+'，'+[itemUses[type],...facts].join('，')+'。';
}
export const defaultSecureTypes=['ammunition','medicine','repair','supply','key','mandel','collectible'];
const quickAccessTypes=new Set(['ammunition','medicine','repair','supply']);
const smallLootTypes=new Set(['attachment','key','mandel','collectible']);
// 后台「快捷存取优先级」里被单独调过的类型。
const priorityOverrides={
  ammunition:['pockets','rig','backpack','secure'],
  key:['backpack','rig','pockets','secure']
};
export const defaultTransferRules={
  secureAllowed:defaultSecureTypes,
  priorities:Object.fromEntries(transferTypes.map(type=>[type,priorityOverrides[type]
    ?? (quickAccessTypes.has(type) ? ['rig','pockets','backpack','secure']
      : smallLootTypes.has(type) ? ['pockets','backpack','rig','secure'] : ['backpack','rig','pockets','secure'])]))
};

export function hasValidSecureValue(value) {
  return Number.isSafeInteger(value)&&value>=0&&value<=1000000000;
}

export function canPlaceInArea(definition,area,allowed=defaultSecureTypes,from=null,warehouses=defaultWarehouses) {
  if (isExpansionSlot(area)) return warehouses[area]?.allowed?.includes(definition.type) ?? false;
  return area!=='secure'||from?.area==='secure'||allowed.includes(definition.type);
}

export function containerBlocks(grid) {
  if (!grid.pattern) return [{id:'A',x:0,y:0,width:grid.columns,height:grid.rows,cellX:0,cellY:0}];
  const groups=new Map();
  grid.pattern.forEach((row,y)=>Array.from(row).forEach((id,x)=>{
    if(id==='.') return;
    const a=groups.get(id) ?? {x1:x,x2:x,y1:y,y2:y,count:0};
    a.x1=Math.min(a.x1,x);a.x2=Math.max(a.x2,x);
    a.y1=Math.min(a.y1,y);a.y2=Math.max(a.y2,y);a.count++;
    groups.set(id,a);
  }));
  const blocks=[];
  for (const [id,area] of groups) {
    const width=area.x2-area.x1+1,height=area.y2-area.y1+1;
    if (width*height!==area.count) return null;
    blocks.push({id,x:grid.layout?.[id]?.x ?? area.x1,y:grid.layout?.[id]?.y ?? area.y1,
      width,height,cellX:area.x1,cellY:area.y1});
  }
  return blocks;
}

function validPosition(point,width,height) {
  return point && Number.isInteger(point.x*2) && Number.isInteger(point.y*2)
    && point.x>=0 && point.y>=0 && point.x+width<=16 && point.y+height<=120;
}
function intersects(a,b) {
  return a.x<b.x+b.width && a.x+a.width>b.x && a.y<b.y+b.height && a.y+a.height>b.y;
}

export function layoutFromBlocks(type,blocks) {
  if (!blocks.length || blocks.length>blockIds.length) throw new Error('容器需要 1–36 个分区。');
  if (blocks.some((item,i)=>!Number.isInteger(item.width) || !Number.isInteger(item.height)
    || item.width<1 || item.height<1 || !validPosition(item,item.width,item.height)
    || blocks.slice(0,i).some(other=>intersects(item,other)))) {
    throw new Error('区块必须有有效尺寸，且不能重叠或超出设计范围。');
  }
  const columns=Math.max(...blocks.map(item=>Math.floor(item.x)+item.width));
  const rows=Math.max(...blocks.map(item=>Math.floor(item.y)+item.height));
  if (blocks.length===1 && blocks[0].x===0 && blocks[0].y===0) return shape(type,{columns,rows});
  const cells=Array.from({length:rows},()=>Array(columns).fill('.'));
  const layout={};
  blocks.forEach((item,index)=>{
    const id=blockIds[index], x=Math.floor(item.x), y=Math.floor(item.y);
    layout[id]={x:item.x,y:item.y};
    for(let row=y;row<y+item.height;row++) cells[row].fill(id,x,x+item.width);
  });
  return shape(type,{columns,rows,pattern:cells.map(row=>row.join('')),layout});
}

export function shape(type, value) {
  if (!types[type]?.container) return null;
  const {columns,rows,pattern,layout} = value ?? {};
  if (!Number.isInteger(columns) || columns<1 || columns>16 || !Number.isInteger(rows) || rows<1 || rows>120) {
    throw new Error('容器宽度需要为 1–16 格，高度需要为 1–120 格。');
  }
  if (pattern != null && (!Array.isArray(pattern) || pattern.length!==rows
    || pattern.some(row => typeof row!=='string' || row.length!==columns || !/^[A-Z0-9.]+$/.test(row))
    || pattern.every(row => /^\.+$/.test(row)))) throw new Error('格子图的行列数须匹配容器，使用 A–Z、0–9 标记分区，点号表示空洞。');
  const result={columns,rows,...(pattern ? {pattern} : {})};
  if (layout!=null) {
    const blocks=pattern && containerBlocks(result);
    if (!blocks || typeof layout!=='object' || Array.isArray(layout) || Object.keys(layout).length!==blocks.length
      || blocks.some(block=>!validPosition(layout[block.id],block.width,block.height))) throw new Error('区块位置无效。');
    const positioned=blocks.map(block=>({...block,x:layout[block.id].x,y:layout[block.id].y}));
    if (positioned.some((block,i)=>positioned.slice(0,i).some(other=>intersects(block,other)))) throw new Error('区块位置重叠。');
    result.layout=Object.fromEntries(positioned.map(({id,x,y})=>[id,{x,y}]));
  }
  return result;
}

export function getArea(items, definitions, area) {
  if (area===mainWarehouse) return defaultWarehouses.main.grid;
  if (isExpansionSlot(area)) {
    const definition=definitions.get(items.find(item=>item.at.slot===area)?.item);
    return definition?.type==='expansion' ? definition.grid : null;
  }
  if (area==='pockets') return pockets;
  if (!carriedAreas.includes(area)) return null;
  const container = items.find(item => item.at.slot===area);
  return definitions.get(container?.item)?.grid ?? null;
}

export function itemSize(definition, rotated) {
  return rotated ? [definition.height, definition.width] : [definition.width, definition.height];
}

export function fits(items, definitions, item, at,getGrid=getArea) {
  const def = definitions.get(item.item);
  if (!def) return false;
  if (at.slot) return (isExpansionSlot(at.slot) ? def.type==='expansion' : slots[at.slot]?.[1]===def.type) && !items.some(o => o.id!==item.id && o.at.slot===at.slot);
  const grid = getGrid(items, definitions, at.area);
  if (!grid || !Number.isInteger(at.x) || !Number.isInteger(at.y) || at.x<0 || at.y<0) return false;
  const [w,h] = itemSize(def,at.rotated);
  if (at.x+w>grid.columns || at.y+h>grid.rows) return false;
  const group = grid.pattern?.[at.y][at.x];
  if (group==='.') return false;
  if (grid.pattern) {
    for (let row=at.y; row<at.y+h; row++) {
      for (let col=at.x; col<at.x+w; col++) {
        if (grid.pattern[row][col]!==group) return false;
      }
    }
  }
  return !items.some(other => {
    if (other.id===item.id || other.at.area!==at.area) return false;
    const [width,height] = itemSize(definitions.get(other.item),other.at.rotated);
    return at.x<other.at.x+width && at.x+w>other.at.x && at.y<other.at.y+height && at.y+h>other.at.y;
  });
}

export function firstFree(items, definitions, item, area, rotated=false,getGrid=getArea) {
  const grid = getGrid(items, definitions, area);
  if (!grid) return null;
  for (let y=0; y<grid.rows; y++) {
    for (let x=0; x<grid.columns; x++) {
      const at={area,x,y,rotated};
      if (fits(items,definitions,item,at,getGrid)) return at;
    }
  }
  return null;
}

export function validInventory(items,definitions,getGrid=getArea) {
  return items.every(item=>fits(items,definitions,item,item.at,getGrid));
}

export function gridMovePlan(items,defs,item,target,secureAllowed,{getGrid,warehouses}) {
  const from=item.at;
  const def=defs.get(item.item);
  if (!canPlaceInArea(def,target.area,secureAllowed,from,warehouses)
    || (from.slot && items.some(entry=>entry.at.area===from.slot))) return null;
  const plan=new Map([[item.id,target]]);
  if (fits(items,defs,item,target,getGrid)) return plan;
  if (!from.area || !fits([],defs,item,target,()=>getGrid(items,defs,target.area))) return null;
  const [width,height]=itemSize(def,target.rotated);
  const [sourceWidth,sourceHeight]=itemSize(def,from.rotated);
  const overlaps=(ax,ay,aw,ah,bx,by,bw,bh)=>ax<bx+bw && ax+aw>bx && ay<by+bh && ay+ah>by;
  if (from.area===target.area && overlaps(target.x,target.y,width,height,from.x,from.y,sourceWidth,sourceHeight)) return null;
  const displaced=[];
  for (const other of items) {
    if (other===item || other.at.area!==target.area) continue;
    const [w,h]=itemSize(defs.get(other.item),other.at.rotated);
    if (!overlaps(target.x,target.y,width,height,other.at.x,other.at.y,w,h)) continue;
    if (other.at.x<target.x || other.at.y<target.y
      || other.at.x+w>target.x+width || other.at.y+h>target.y+height
      || !canPlaceInArea(defs.get(other.item),from.area,secureAllowed,other.at,warehouses)) return null;
    displaced.push({other,w,h});
  }
  if (!displaced.length) return null;
  if (width===sourceWidth && height===sourceHeight) {
    for (const {other} of displaced) {
      plan.set(other.id,{...other.at,area:from.area,x:from.x+other.at.x-target.x,y:from.y+other.at.y-target.y});
    }
  } else {
    // 旋转后目标矩形与源矩形互为转置：被替换的物品随区域一起旋转 90°，按旋转后的相对位置填入腾出的格子。
    for (const {other,w,h} of displaced) {
      const dx=other.at.x-target.x;
      const dy=other.at.y-target.y;
      plan.set(other.id,{
        ...other.at,
        area:from.area,
        x:from.x+height-dy-h,
        y:from.y+dx,
        rotated:w===h ? !!other.at.rotated : !other.at.rotated
      });
    }
  }
  const planned=items.map(entry=>plan.has(entry.id) ? {...entry,at:plan.get(entry.id)} : entry);
  return planned.every(entry=>!plan.has(entry.id) || fits(planned,defs,entry,entry.at,getGrid)) ? plan : null;
}

export function gridDragTarget(items,defs,drag,area,block,hoverX,hoverY,secureAllowed,options) {
  const {width,height,cellX,cellY}=block;
  if (hoverX<0 || hoverY<0 || hoverX>=width || hoverY>=height) return null;
  const {item,definition,rotated,grabX,grabY}=drag;
  function candidate(turn) {
    const [itemWidth,itemHeight]=itemSize(definition,turn);
    const flipped=turn!==!!item.at.rotated;
    const clockwise=!item.at.rotated;
    const anchorX=!flipped ? grabX : clockwise ? itemWidth-1-grabY : grabY;
    const anchorY=!flipped ? grabY : clockwise ? grabX : itemHeight-1-grabX;
    const x=Math.max(0,Math.min(hoverX-anchorX,width-itemWidth));
    const y=Math.max(0,Math.min(hoverY-anchorY,height-itemHeight));
    const at={area,x:cellX+x,y:cellY+y,rotated:turn};
    const valid=itemWidth<=width && itemHeight<=height
      && !!gridMovePlan(items,defs,item,at,secureAllowed,options);
    return {x,y,width:itemWidth,height:itemHeight,at,valid};
  }
  const preferred=candidate(rotated);
  if (preferred.valid || definition.width===definition.height) return preferred;
  const alternate=candidate(!rotated);
  return alternate.valid ? alternate : preferred;
}

export function relocate(items,defs,action,secureAllowed=defaultSecureTypes,{
  getGrid=getArea,validate=validInventory,warehouses=defaultWarehouses,fallbackAreas=Object.keys(warehouses)
}={}) {
  const item=items.find(entry=>entry.id===action.id);
  if (!item) throw new Error('该物品已不在当前位置。');
  const from=item.at;
  if (isExpansionSlot(from.slot)) throw new Error('请通过扩容箱管理卸载。');
  let target;
  if (Object.hasOwn(slots,action.slot ?? '')) {
    target={slot:action.slot};
    if (slots[target.slot][1]!==defs.get(item.item).type) throw new Error('物品类型与装备槽不符。');
  } else if (getGrid(items,defs,action.area)) {
    target={area:action.area,x:action.x,y:action.y,rotated:action.rotated===true};
  } else {
    throw new Error('请选择有效的装备槽或格子。');
  }
  if (target.area && from.area) {
    const plan=gridMovePlan(items,defs,item,target,secureAllowed,{getGrid,warehouses});
    if (!plan) throw new Error('空间不足、跨越隔层或物品无法整体交换。');
    const planned=items.map(entry=>plan.has(entry.id) ? {...entry,at:plan.get(entry.id)} : entry);
    if (!validate(planned,defs,getGrid)) throw new Error('无法放到目标格子。');
    for (const entry of items) if (plan.has(entry.id)) entry.at=plan.get(entry.id);
    return;
  }
  if (!canPlaceInArea(defs.get(item.item),target.area,secureAllowed,from,warehouses)) {
    throw new Error(target.area==='secure'?'这种物品不能放入安全箱。':'该扩容箱不接收这种物品。');
  }
  if (from.slot && from.slot!==target.slot && items.some(entry=>entry.at.area===from.slot)) {
    throw new Error('请先清空要卸下的容器。');
  }
  const displaced=target.slot && items.find(entry=>entry.id!==item.id && entry.at.slot===target.slot);
  const moved={...item,at:target};
  const movedAside=displaced ? {...displaced,at:from} : null;
  const planned=items.map(entry=>entry===item ? moved : entry===displaced ? movedAside : entry);
  if (displaced) {
    if (!canPlaceInArea(defs.get(displaced.item),from.area,secureAllowed,displaced.at,warehouses) || !fits(planned,defs,movedAside,from,getGrid)) {
      movedAside.at=null;
      for (const area of fallbackAreas) {
        if (!canPlaceInArea(defs.get(displaced.item),area,secureAllowed,displaced.at,warehouses)) continue;
        // Keep the displaced entry out of the grid until its new position is chosen.
        const remaining=planned.filter(entry=>entry!==movedAside);
        movedAside.at=firstFree(remaining,defs,movedAside,area,false,getGrid)
          ?? firstFree(remaining,defs,movedAside,area,true,getGrid);
        if (movedAside.at) break;
      }
      if (!movedAside.at) throw new Error('没有足够空间收纳换下的装备。');
    }
  }
  if (!validate(planned,defs,getGrid)) throw new Error(displaced && defs.get(item.item).grid
    ? '新容器不能保留原有物品的摆放位置，请先整理该容器。'
    : '空间不足、跨越隔层或装备类型不匹配。');
  item.at=moved.at;
  if (displaced) displaced.at=movedAside.at;
}
