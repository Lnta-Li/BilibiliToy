import {gameImage, setGameImage} from './game-assets.js';
import {types,slots,wornSlots,carriedAreas,warehouseCategories,inventoryGrid,warehouseMaxRows,warehouseUpgradeRows,itemSize,qualityOf,defaultQualityColors,containerBlocks,defaultContainerGap,defaultItemGap,defaultMobileItemGap,defaultItemHover,currencyName,canPlaceInArea,fits,relocate} from './inventory-model.js';
import {createMarketView} from './market-ui.js';
import {showToast as message} from './toast.js';
import {bindItemMenu,closeItemMenu} from './item-menu.js';

const $=id=>document.getElementById(id);
const cellLength=count=>'calc('+count+' * var(--inv-cell-size, 56px))';
const SINGLE_CLICK_DELAY=500;
const QUALITY_INK={1:'#C4C4C2',2:'#2ACA96',3:'#589FDC',4:'#9A71DC',5:'#D0814D',6:'#DA5758',7:'#656ADC'};
let data;
let defs=new Map();
let dragging=null;
let dropMarker=null;
let pending=false;
let loading;
let card;
let cardCleanup;
let detailTimer;
let activeWarehouse=Object.keys(warehouseCategories)[0];
let draggedWarehouse=null;
/* 手机端横向滑动拾起，纵向滑动交给滚动容器，长按打开菜单。 */
const TOUCH_MENU_DELAY=380;
const TOUCH_DRAG_SLOP=8;
const TOUCH_SCROLL_EDGE=36;
const TOUCH_SCROLL_SPEED=520;
const TOUCH_DRAG_ENABLED=document.documentElement.dataset.device==='mobile';
let touchDrag=null;
let lastTouchTap;
let suppressClickUntil=0;
const warehouseScroll=new Map();
const getGrid=(items,definitions,area)=>inventoryGrid(data.warehouses,data.state.warehouseUpgrades)(items,definitions,area);
const formatter=new Intl.NumberFormat('zh-CN');
if (typeof BroadcastChannel==='function') {
  const channel=new BroadcastChannel('inventory-colors');
  channel.addEventListener('message',event=>{
    if (!data) return;
    data.colors=event.data.colors;
    data.containerGap=event.data.containerGap;
    data.itemGap=event.data.itemGap;
    data.mobileItemGap=event.data.mobileItemGap ?? data.mobileItemGap;
    data.itemHover=event.data.itemHover;
    render();
  });
  const transferUpdates=new BroadcastChannel('inventory-transfer-rules');
  transferUpdates.addEventListener('message',event=>{
    if (!data || !Array.isArray(event.data?.secureAllowed)) return;
    data.secureAllowed=event.data.secureAllowed;
    dragging?.slotChecks.clear();
  });
  const warehouseUpdates=new BroadcastChannel('inventory-warehouses');
  warehouseUpdates.addEventListener('message',()=>void openInventory());
}
const itemKind=type=>types[type].label;
const slotIcons={
  helmet:'/slot-placeholder/helmet.png',
  armor:'/slot-placeholder/armor.png',
  rig:'/slot-placeholder/chest.png',
  backpack:'/slot-placeholder/bag.png',
  sidearm:'/slot-placeholder/pistol.png',
  primary:'/slot-placeholder/weapon.png',
  secondary:'/slot-placeholder/weapon.png',
  secure:'/safebox/3x3.png'
};
const fallbackSlotIcons={melee:'18100000002'};

function element(tag,className,text) {
  const node=document.createElement(tag);
  if (className) node.className=className;
  if (text!=null) node.textContent=text;
  return node;
}
function qualityBackground(quality,color) {
  return quality==='7'
    ? 'linear-gradient(135deg, #9c79db42, transparent 42%, #60c6bd33), '+color
    : 'linear-gradient(155deg, #ffffff0c, transparent 48%, #00000036), '+color;
}
function itemColor(node,item) {
  const quality=qualityOf(item);
  const color=data.colors?.[quality] ?? defaultQualityColors[quality] ?? defaultQualityColors['1'];
  node.dataset.quality=quality;
  node.style.setProperty('--item-quality',qualityBackground(quality,color));
  node.style.setProperty('--quality-ink',quality==='weapon' ? '#C4C4C2' : (QUALITY_INK[quality] ?? '#C4C4C2'));
}
function qualityIcon(item,size=14) {
  const quality=qualityOf(item);
  if (quality==='weapon') return null;
  const icon=element('span','depot-quality-mark');
  icon.style.width=size+'px';
  icon.style.height=size+'px';
  Promise.resolve(gameImage('icons/quality/q'+quality+'.png')).then(source => {
    const url='url('+JSON.stringify(source)+')';
    if (quality==='7') icon.style.backgroundImage=url;
    else {
      icon.style.maskImage=url;
      icon.style.webkitMaskImage=url;
      icon.style.backgroundColor=QUALITY_INK[quality] ?? '#ccc';
    }
  }).catch(() => {});
  return icon;
}
function visual(definition) {
  if (!definition.image) return element('span','inv-symbol',itemKind(definition.type));
  const img=new Image();
  img.alt='';
  img.loading='lazy';
  setGameImage(img, definition.image, 'item:' + definition.id);
  img.draggable=false;
  return img;
}
function shortName(definition) {
  return definition.source?.shortName || definition.name;
}
function nameBlock(definition) {
  const wrap=element('div','inv-tile-name');
  const lines=String(shortName(definition)).split('\n').map(line=>line.trim()).filter(Boolean);
  for(const line of lines.slice(0,2)) wrap.append(element('span',null,line));
  if (definition.source?.shortNameSec) wrap.append(element('span',null,definition.source.shortNameSec));
  return wrap;
}
function slotNameBlock(definition) {
  const wrap=element('div','slot-name');
  const lines=String(shortName(definition)).split('\n').map(line=>line.trim()).filter(Boolean);
  for(const line of lines.slice(0,2)) wrap.append(element('span',null,line));
  const caliber=caliberName(definition.source?.caliber);
  if (definition.source?.shortNameSec) wrap.append(element('span',null,definition.source.shortNameSec));
  else if (caliber && (definition.type==='rifle' || definition.type==='sidearm')) wrap.append(element('span',null,caliber));
  return wrap;
}
function metaNode(definition) {
  const attributes=definition.attributes ?? {};
  const source=definition.source ?? {};
  if (definition.type==='rifle' || definition.type==='sidearm') {
    if (source.magazine!=null) return tileStat('ammo','弹量',source.magazine+'/'+source.magazine);
  }
  if (definition.type==='ammunition' && attributes.count!=null) {
    return tileStat('stack','数量',attributes.count);
  }
  if ((definition.type==='armor' || definition.type==='helmet') && attributes.durability!=null) {
    const value=Number(attributes.durability).toFixed(1);
    return tileStat('durability','耐久',value+'/'+value);
  }
  if (definition.type==='key' && attributes.durability!=null) {
    return tileStat('uses','次数',attributes.durability);
  }
  if (definition.type==='repair' && (attributes.repairPoints!=null || source.repairPoints!=null)) {
    return tileStat('durability','维修点',attributes.repairPoints ?? source.repairPoints);
  }
  if (definition.type==='medicine' || definition.type==='supply') {
    if (attributes.uses!=null) return tileStat('uses','次数',attributes.uses+'/'+attributes.uses);
    if (source.charge!=null) return tileStat('durability','容量',source.charge);
  }
  return null;
}
function tileStat(kind,label,value) {
  const stat=element('span','inv-tile-stat',value);
  stat.dataset.stat=kind;
  stat.setAttribute('aria-label',label+' '+value);
  return stat;
}
function hasContents(item) {
  return !!item.at.slot && data.state.items.some(entry=>entry.at.area===item.at.slot);
}

function clearDropMarkers() {
  dropMarker?.remove();
  dropMarker=null;
  $('inventory-screen').querySelector('.inv-drop-ok,.inv-drop-no')?.classList.remove('inv-drop-ok','inv-drop-no');
}
function clearSlotMarker(button) {
  button.classList.remove('inv-drop-ok','inv-drop-no');
}
function clearTouchTargets() {
  for (const node of document.querySelectorAll('#inventory-screen .inv-drop-ok, #inventory-screen .inv-drop-no, #inventory-screen .is-drop-target')) {
    node.classList.remove('inv-drop-ok','inv-drop-no','is-drop-target');
  }
  clearDropMarkers();
}
function cancelTouchDrag() {
  const state=touchDrag;
  if (!state) return;
  touchDrag=null;
  clearTimeout(state.timer);
  cancelAnimationFrame(state.scrollFrame);
  window.removeEventListener('pointermove',state.onMove);
  window.removeEventListener('pointerup',state.onEnd);
  window.removeEventListener('pointercancel',state.onEnd);
  document.removeEventListener('touchmove',state.preventScroll);
  document.body.classList.remove('inv-touch-dragging');
  state.ghost?.remove();
  if (!state.active) return;
  state.button.classList.remove('dragging');
  if (dragging?.touch===state) dragging=null;
  clearTouchTargets();
}
function finishDrag() {
  if (touchDrag?.active) {
    cancelTouchDrag();
    return;
  }
  touchDrag && cancelTouchDrag();
  dragging?.button.classList.remove('dragging');
  dragging=null;
  clearTouchTargets();
}
function touchDropTarget(x,y) {
  const hit=document.elementFromPoint(x,y);
  if (!hit || !hit.closest('#inventory-screen')) return null;
  const tab=hit.closest('.inv-warehouse-tab');
  if (tab) return {kind:'tab',node:tab};
  const slot=hit.closest('[data-slot]');
  if (slot) return {kind:'slot',node:slot};
  const grid=hit.closest('.inv-grid');
  if (grid) return {kind:'grid',node:grid,block:grid._invBlock};
  return null;
}
function clearTouchHover(state) {
  if (state.hoverSlot) state.hoverSlot.classList.remove('inv-drop-ok','inv-drop-no');
  if (state.hoverTab) state.hoverTab.classList.remove('is-drop-target');
  if (state.hoverGrid) clearDropMarkers();
  state.hoverGrid=state.hoverSlot=state.hoverTab=null;
}
function updateTouchTarget(state,x,y) {
  const target=touchDropTarget(x,y);
  if (!target) {
    clearTouchHover(state);
    return;
  }
  if (target.kind==='grid') {
    if (state.hoverGrid!==target.node) {
      clearTouchHover(state);
      state.hoverGrid=target.node;
    }
    const result=target.block ? gridTarget(target.node,target.node.dataset.area,target.block,{clientX:x,clientY:y}) : null;
    if (result) showGridMarker(target.node,result);
    else clearDropMarkers();
    return;
  }
  if (target.kind==='slot') {
    if (state.hoverSlot!==target.node) {
      clearTouchHover(state);
      state.hoverSlot=target.node;
    }
    const valid=slotAccepts(target.node.dataset.slot);
    target.node.classList.toggle('inv-drop-ok',valid);
    target.node.classList.toggle('inv-drop-no',!valid);
    return;
  }
  if (state.hoverTab!==target.node) {
    clearTouchHover(state);
    state.hoverTab=target.node;
  }
  const area=target.node.dataset.warehouseTab;
  const can=!pending && dragging?.item.at.area!==area
    && canPlaceInArea(dragging.definition,area,data.secureAllowed,dragging.item.at,data.warehouses);
  target.node.classList.toggle('is-drop-target',!!can);
}
function scrollTouchEdge(state,time) {
  state.scrollFrame=0;
  if (touchDrag!==state || !state.active) return;
  const {lastX:x,lastY:y}=state;
  const hit=document.elementFromPoint(x,y);
  const panel=hit?.closest('#inventory-equips, #inventory-warehouse');
  const scroller=panel?.id==='inventory-warehouse' ? panel.querySelector('.inv-compartment-body') : panel;
  if (!scroller) return;
  const rect=scroller.getBoundingClientRect();
  if (x<rect.left || x>rect.right) return;
  const edge=Math.min(TOUCH_SCROLL_EDGE,scroller.clientHeight/3);
  if (!edge) return;
  const down=Math.max(0,Math.min(1,(y-rect.bottom+edge)/edge));
  const up=Math.max(0,Math.min(1,(rect.top+edge-y)/edge));
  const speed=down-up;
  if (!speed) return;
  const previous=scroller.scrollTop;
  const elapsed=Math.min(32,time-(state.scrollTime ?? time-16));
  scroller.scrollTop=previous+Math.sign(speed)*Math.max(1,Math.abs(speed)*TOUCH_SCROLL_SPEED*elapsed/1000);
  if (scroller.scrollTop===previous) return;
  updateTouchTarget(state,x,y);
  state.scrollTime=time;
  state.scrollFrame=requestAnimationFrame(next=>scrollTouchEdge(state,next));
}

function queueTouchScroll(state) {
  if (state.scrollFrame) return;
  state.scrollTime=undefined;
  state.scrollFrame=requestAnimationFrame(time=>scrollTouchEdge(state,time));
}

function moveTouchGhost(state) {
  if (!state.ghost) return;
  state.ghost.style.left=(state.lastX-state.grabX)+'px';
  state.ghost.style.top=(state.lastY-state.grabY)+'px';
}
function startTouchDrag(state) {
  if (touchDrag!==state || state.active) return;
  if (pending || !state.button.isConnected || $('inventory-screen').hidden) {
    cancelTouchDrag();
    return;
  }
  const item=state.item;
  const definition=defs.get(item.item);
  if (!definition) {
    cancelTouchDrag();
    return;
  }
  closeCard();
  closeItemMenu();
  const rect=state.button.getBoundingClientRect();
  const [width,height]=itemSize(definition,item.at.rotated);
  clearTimeout(state.timer);
  state.active=true;
  state.grabX=Math.max(0,Math.min(state.startX-rect.left,rect.width-1));
  state.grabY=Math.max(0,Math.min(state.startY-rect.top,rect.height-1));
  dragging={
    item,definition,button:state.button,slotChecks:new Map(),
    grabX:Math.floor(state.grabX/rect.width*width),
    grabY:Math.floor(state.grabY/rect.height*height),
    touch:state
  };
  state.button.classList.add('dragging');
  suppressClickUntil=Date.now()+600;
  const ghost=state.button.cloneNode(true);
  ghost.classList.add('inv-touch-ghost');
  ghost.removeAttribute('data-instance');
  ghost.setAttribute('aria-hidden','true');
  ghost.style.width=rect.width+'px';
  ghost.style.height=rect.height+'px';
  ghost.style.setProperty('--inv-cell-size',getComputedStyle(state.button).getPropertyValue('--inv-cell-size'));
  ghost.style.left=(state.startX-state.grabX)+'px';
  ghost.style.top=(state.startY-state.grabY)+'px';
  document.body.append(ghost);
  state.ghost=ghost;
  document.body.classList.add('inv-touch-dragging');
  try { navigator.vibrate?.(12); } catch {}
  moveTouchGhost(state);
  updateTouchTarget(state,state.lastX,state.lastY);
  queueTouchScroll(state);
}
function handleTouchMove(event,state) {
  if (event.pointerId!==state.id || state.menuOpened) return;
  state.lastX=event.clientX;
  state.lastY=event.clientY;
  if (!state.active) {
    const dx=Math.abs(event.clientX-state.startX);
    const dy=Math.abs(event.clientY-state.startY);
    if (Math.max(dx,dy)<TOUCH_DRAG_SLOP) return;
    lastTouchTap=undefined;
    if (dx>dy) startTouchDrag(state);
    else cancelTouchDrag();
    return;
  }
  event.preventDefault();
  moveTouchGhost(state);
  updateTouchTarget(state,event.clientX,event.clientY);
  queueTouchScroll(state);
}
function handleTouchEnd(event,state) {
  if (event.pointerId!==state.id) return;
  if (event.type==='pointercancel') {
    lastTouchTap=undefined;
    finishDrag();
    return;
  }
  state.lastX=event.clientX;
  state.lastY=event.clientY;
  if (!state.active) {
    cancelTouchDrag();
    suppressClickUntil=Date.now()+600;
    if (!state.menuOpened) tapTouchItem(state);
    return;
  }
  suppressClickUntil=Date.now()+600;
  const item=dragging?.item;
  const target=touchDropTarget(event.clientX,event.clientY);
  if (item && target?.kind==='grid' && target.block) {
    const result=gridTarget(target.node,target.node.dataset.area,target.block,{clientX:event.clientX,clientY:event.clientY});
    if (result) {
      if (result.valid) moveTo(item,result.at);
      else message('这里摆放不下。');
    }
  } else if (item && target?.kind==='slot') {
    if (slotAccepts(target.node.dataset.slot)) moveTo(item,{slot:target.node.dataset.slot});
    else message('该装备槽与物品类型不匹配。');
  } else if (item && target?.kind==='tab') {
    const area=target.node.dataset.warehouseTab;
    const can=!pending && item.at.area!==area
      && canPlaceInArea(dragging.definition,area,data.secureAllowed,item.at,data.warehouses);
    if (can) {
      const id=item.id;
      finishDrag();
      void act({kind:'storeInWarehouse',area,id},'已存入'+warehouseLabel(area)+'。');
      return;
    }
  }
  finishDrag();
}
function quickUseItem(item) {
  closeCard();
  if (!dragging) void act({kind:'quickUse',id:item.id,area:activeWarehouse},result=>result.itemAction==='equip' ? '已装备。' : '已转移。');
}

function tapTouchItem({button,item}) {
  const now=Date.now();
  if (lastTouchTap?.button===button && now-lastTouchTap.time<=SINGLE_CLICK_DELAY) {
    lastTouchTap=undefined;
    quickUseItem(item);
    return;
  }
  lastTouchTap={button,time:now};
  detailTimer=setTimeout(()=>{
    lastTouchTap=undefined;
    if (button.isConnected && !$('inventory-screen').hidden) openCard(item,button);
  },SINGLE_CLICK_DELAY);
}

function beginTouchPress(event,button,item,showMenu) {
  if (!TOUCH_DRAG_ENABLED || pending || $('inventory-screen').hidden) return;
  if (event.pointerType==='mouse' || !event.isPrimary || event.button!==0) return;
  cancelTouchDrag();
  clearTimeout(detailTimer);
  const state={
    id:event.pointerId,button,item,
    startX:event.clientX,startY:event.clientY,
    lastX:event.clientX,lastY:event.clientY,
    timer:0,scrollFrame:0,active:false,ghost:null,grabX:0,grabY:0,
    hoverGrid:null,hoverSlot:null,hoverTab:null
  };
  state.preventScroll=ev=>{ if (state.active && ev.cancelable) ev.preventDefault(); };
  state.onMove=event=>handleTouchMove(event,state);
  state.onEnd=event=>handleTouchEnd(event,state);
  state.timer=setTimeout(()=>{
    if (!button.isConnected || pending || $('inventory-screen').hidden) return;
    lastTouchTap=undefined;
    state.menuOpened=true;
    showMenu(state.lastX,state.lastY);
  },TOUCH_MENU_DELAY);
  touchDrag=state;
  document.addEventListener('touchmove',state.preventScroll,{passive:false});
  window.addEventListener('pointermove',state.onMove,{passive:false});
  window.addEventListener('pointerup',state.onEnd);
  window.addEventListener('pointercancel',state.onEnd);
}
function attachItem(button,item) {
  button.dataset.instance=item.id;
  button.draggable=true;
  const equippable=!wornSlots.includes(item.at.slot)&&wornSlots.some(slot=>slots[slot][1]===defs.get(item.item).type);
  const showMenu=bindItemMenu(button,()=>[
    ...(equippable ? [{id:'equip',disabled:pending,run:()=>act({kind:'equip',id:item.id},'已装备。')}] : []),
    {id:'transfer',disabled:pending,run:()=>act({kind:'transfer',id:item.id,area:activeWarehouse},'已转移。')}
  ],{beforeOpen:closeCard});
  button.addEventListener('dragstart',event=>{
    if (touchDrag) {
      event.preventDefault();
      return;
    }
    if (pending) {
      event.preventDefault();
      return;
    }
    const definition=defs.get(item.item);
    closeCard();
    closeItemMenu();
    const rect=button.getBoundingClientRect();
    const [width,height]=itemSize(definition,item.at.rotated);
    const offsetX=Math.max(0,Math.min(event.clientX-rect.left,rect.width-1));
    const offsetY=Math.max(0,Math.min(event.clientY-rect.top,rect.height-1));
    dragging={
      item,definition,button,slotChecks:new Map(),
      grabX:Math.floor(offsetX/rect.width*width),
      grabY:Math.floor(offsetY/rect.height*height)
    };
    event.dataTransfer.effectAllowed='move';
    event.dataTransfer.setData('text/plain',item.id);
    event.dataTransfer.setDragImage(button,offsetX,offsetY);
    requestAnimationFrame(()=>{
      if (dragging?.item===item) button.classList.add('dragging');
    });
  });
  button.addEventListener('dragend',finishDrag);
  button.addEventListener('pointerdown',event=>beginTouchPress(event,button,item,showMenu));
  button.addEventListener('contextmenu',event=>{
    if (touchDrag?.button!==button) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  },true);
  button.addEventListener('click',event=>{
    if (Date.now()<suppressClickUntil || dragging) return;
    clearTimeout(detailTimer);
    if (event.detail>1) return;
    if (event.detail===0) {
      openCard(item,button);
      return;
    }
    detailTimer=setTimeout(()=>{
      if (button.isConnected && !$('inventory-screen').hidden) openCard(item,button);
    },SINGLE_CLICK_DELAY);
  });
  button.addEventListener('dblclick',event=>{
    event.preventDefault();
    if (Date.now()>=suppressClickUntil) quickUseItem(item);
  });
}
function slotAccepts(slot) {
  if (dragging.slotChecks.has(slot)) return dragging.slotChecks.get(slot);
  let valid=true;
  try {
    const items=data.state.items.map(item=>({...item}));
    relocate(items,defs,{id:dragging.item.id,slot},data.secureAllowed,{getGrid,warehouses:data.warehouses});
  } catch {
    valid=false;
  }
  dragging.slotChecks.set(slot,valid);
  return valid;
}

function lockIcon() {
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('class','slot-lock');
  svg.setAttribute('aria-hidden','true');
  const path=document.createElementNS('http://www.w3.org/2000/svg','path');
  path.setAttribute('d','M7 10V7a5 5 0 0 1 10 0v3M5.5 10h13A1.5 1.5 0 0 1 20 11.5v8A1.5 1.5 0 0 1 18.5 21h-13A1.5 1.5 0 0 1 4 19.5v-8A1.5 1.5 0 0 1 5.5 10z');
  path.setAttribute('fill','none');
  path.setAttribute('stroke','currentColor');
  path.setAttribute('stroke-width','1.6');
  svg.append(path);
  return svg;
}
function placeholderImage(slot) {
  const icon=slotIcons[slot];
  const fallback=fallbackSlotIcons[slot];
  if (!icon && !fallback) return null;
  const image=new Image();
  image.alt='';
  setGameImage(image, icon || '/media/items/reference/'+fallback+'.webp');
  image.className='inv-placeholder';
  image.draggable=false;
  return image;
}
function slotDropHandlers(button,slot) {
  button.addEventListener('dragover',event=>{
    if (!dragging) return;
    event.preventDefault();
    if (!button.matches('.inv-drop-ok,.inv-drop-no')) clearDropMarkers();
    const valid=slotAccepts(slot);
    event.dataTransfer.dropEffect=valid ? 'move' : 'none';
    button.classList.toggle('inv-drop-ok',valid);
    button.classList.toggle('inv-drop-no',!valid);
  });
  button.addEventListener('dragleave',event=>{
    if (event.relatedTarget && !button.contains(event.relatedTarget)) clearSlotMarker(button);
  });
  button.addEventListener('drop',event=>{
    if (!dragging) return;
    event.preventDefault();
    const item=dragging.item;
    const valid=slotAccepts(slot);
    clearSlotMarker(button);
    if (valid) moveTo(item,{slot});
    else message('该装备槽与物品类型不匹配。');
  });
}

function equip(slot) {
  const [label]=slots[slot];
  const item=data.state.items.find(entry=>entry.at.slot===slot);
  const definition=item && defs.get(item.item);
  const button=element('button','inv-equip');
  button.type='button';
  button.dataset.slot=slot;
  button.setAttribute('aria-label',definition ? label+'：'+definition.name : label+'：空');
  if (definition) {
    itemColor(button,definition);
    button.append(visual(definition),slotNameBlock(definition));
    const meta=metaNode(definition);
    if (meta) button.append(meta);
    attachItem(button,item);
  } else {
    const image=placeholderImage(slot);
    if (image) button.append(image);
    else button.append(element('span','inv-empty','＋'));
    button.append(element('span','slot-caption',label));
    if (slot==='melee') {
      button.append(lockIcon());
    }
  }
  slotDropHandlers(button,slot);
  return button;
}

function containerTile(area) {
  const item=data.state.items.find(entry=>entry.at.slot===area);
  const definition=item && defs.get(item.item);
  const tile=element('button','inv-tile inv-container-tile');
  tile.type='button';
  tile.dataset.slot=area;
  tile.setAttribute('aria-label',definition ? slots[area][0]+'：'+definition.name : slots[area][0]+'：未装备');
  if (definition) {
    itemColor(tile,definition);
    tile.append(visual(definition),nameBlock(definition));
    const meta=metaNode(definition);
    if (meta) tile.append(meta);
    attachItem(tile,item);
  } else {
    tile.classList.add('is-empty');
    const image=placeholderImage(area);
    if (image) tile.append(image);
    else tile.append(element('span','inv-empty','＋'));
  }
  slotDropHandlers(tile,area);
  return tile;
}

function gridTarget(marker,area,block,event) {
  const {width,height,cellX,cellY}=block;
  const rect=marker.getBoundingClientRect();
  const cell=marker.firstElementChild.getBoundingClientRect();
  const hoverX=Math.floor((event.clientX-rect.left)/cell.width);
  const hoverY=Math.floor((event.clientY-rect.top)/cell.height);
  if (hoverX<0 || hoverY<0 || hoverX>=width || hoverY>=height) return null;
  const x=hoverX-dragging.grabX;
  const y=hoverY-dragging.grabY;
  const [itemWidth,itemHeight]=itemSize(dragging.definition,dragging.item.at.rotated);
  const at={area,x:cellX+x,y:cellY+y,rotated:!!dragging.item.at.rotated};
  let valid=x>=0 && y>=0 && x+itemWidth<=width && y+itemHeight<=height
    && canPlaceInArea(dragging.definition,area,data.secureAllowed,dragging.item.at,data.warehouses)
    && fits(data.state.items,defs,dragging.item,at,getGrid);
  if (dragging.item.at.slot && dragging.definition.grid && hasContents(dragging.item)) valid=false;
  return {x,y,width:itemWidth,height:itemHeight,at,valid};
}
function showGridMarker(marker,target) {
  if (dropMarker?.parentNode!==marker) {
    clearDropMarkers();
    dropMarker=element('div','inv-drop');
    marker.append(dropMarker);
  }
  const cols=Number(marker.style.getPropertyValue('--cols'));
  const rows=Number(marker.style.getPropertyValue('--rows'));
  const x=Math.max(0,target.x);
  const y=Math.max(0,target.y);
  const width=Math.min(target.x+target.width,cols)-x;
  const height=Math.min(target.y+target.height,rows)-y;
  setGridRect(dropMarker,x,y,width,height);
  dropMarker.classList.toggle('invalid',!target.valid);
}

function setGridRect(node,x,y,width,height) {
  node.style.setProperty('--tile-left',cellLength(x));
  node.style.setProperty('--tile-top',cellLength(y));
  node.style.setProperty('--tile-width',cellLength(width));
  node.style.setProperty('--tile-height',cellLength(height));
}

function gridPart(area,grid,block) {
  const {width,height,cellX,cellY}=block;
  const marker=element('div','inv-grid');
  marker.dataset.area=area;
  marker._invBlock=block;
  marker.style.setProperty('--cols',width);
  marker.style.setProperty('--rows',height);
  for (let y=0; y<height; y++) {
    for (let x=0; x<width; x++) {
      const group=grid.pattern?.[y+cellY][x+cellX];
      const empty=group==='.';
      const cell=element('button','inv-cell');
      cell.type='button';
      cell.tabIndex=x===0&&y===0 ? 0 : -1;
      cell.style.left=cellLength(x);
      cell.style.top=cellLength(y);
      cell.setAttribute('aria-label','第 '+(y+cellY+1)+' 行第 '+(x+cellX+1)+' 格');
      cell.disabled=empty;
      cell.addEventListener('click',()=>closeCard());
      cell.addEventListener('keydown',event=>{
        const arrows={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
        if (!Object.hasOwn(arrows,event.key)) return;
        const [dx,dy]=arrows[event.key];
        const col=x+dx,row=y+dy;
        if(col<0||col>=width||row<0||row>=height) return;
        event.preventDefault();
        marker.querySelectorAll('.inv-cell')[row*width+col]?.focus();
      });
      marker.append(cell);
    }
  }
  for(const item of data.state.items.filter(entry=>entry.at.area===area&&entry.at.x>=cellX&&entry.at.x<cellX+width&&entry.at.y>=cellY&&entry.at.y<cellY+height)) {
    const definition=defs.get(item.item);
    const [itemWidth,itemHeight]=itemSize(definition,item.at.rotated);
    const tile=element('button','inv-tile');
    itemColor(tile,definition);
    tile.type='button';
    setGridRect(tile,item.at.x-cellX,item.at.y-cellY,itemWidth,itemHeight);
    tile.title=definition.name;
    tile.setAttribute('aria-label',definition.name);
    const image=visual(definition);
    if (item.at.rotated && image.tagName==='IMG') {
      image.classList.add('inv-rotated');
      image.style.width='calc('+cellLength(itemHeight)+' - 9px)';
      image.style.height='calc('+cellLength(itemWidth)+' - 9px)';
    }
    tile.append(image,nameBlock(definition));
    const meta=metaNode(definition);
    if (meta) tile.append(meta);
    attachItem(tile,item);
    marker.append(tile);
  }
  marker.addEventListener('dragover',event=>{
    if (!dragging) return;
    event.preventDefault();
    const target=gridTarget(marker,area,block,event);
    event.dataTransfer.dropEffect=target?.valid ? 'move' : 'none';
    if (target) showGridMarker(marker,target);
    else clearDropMarkers();
  });
  marker.addEventListener('dragleave',event=>{
    if (dropMarker?.parentNode===marker && event.relatedTarget && !marker.contains(event.relatedTarget)) clearDropMarkers();
  });
  marker.addEventListener('drop',event=>{
    if (!dragging) return;
    event.preventDefault();
    const item=dragging.item;
    const target=gridTarget(marker,area,block,event);
    clearDropMarkers();
    if (target?.valid) moveTo(item,target.at);
    else message('这里摆放不下。');
  });
  return marker;
}

function board(area,grid) {
  const wrapper=element('div','inv-board');
  const blocks=containerBlocks(grid) ?? [{x:0,y:0,cellX:0,cellY:0,width:grid.columns,height:grid.rows}];
  if (blocks.length===1 && blocks[0].x===0 && blocks[0].y===0) {
    wrapper.style.setProperty('--cols',grid.columns);
    wrapper.append(gridPart(area,grid,blocks[0]));
    return wrapper;
  }
  const columns=Math.max(...blocks.map(block=>block.x+block.width));
  const rows=Math.max(...blocks.map(block=>block.y+block.height));
  wrapper.classList.add('inv-segmented');
  wrapper.style.setProperty('--board-cols',columns);
  wrapper.style.setProperty('--rows',rows);
  wrapper.style.setProperty('--gap',(data.containerGap ?? defaultContainerGap)+'px');
  for (const block of blocks) {
    const part=gridPart(area,grid,block);
    part.style.setProperty('--block-x',block.x);
    part.style.setProperty('--block-y',block.y);
    wrapper.append(part);
  }
  return wrapper;
}

function warehouseSortButton() {
  const button=element('button','depot-icon-button depot-sort');
  button.type='button';
  button.disabled=!data.state.items.some(item=>Object.hasOwn(warehouseCategories,item.at.area));
  button.title='一键整理全部仓库';
  button.setAttribute('aria-label',button.title);
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('aria-hidden','true');
  const path=document.createElementNS(svg.namespaceURI,'path');
  path.setAttribute('d','M3 5h11M3 10h8M3 15h5M18 6v12m-4-4 4 4 4-4');
  path.setAttribute('fill','none');
  path.setAttribute('stroke','currentColor');
  path.setAttribute('stroke-width','1.8');
  path.setAttribute('stroke-linecap','round');
  path.setAttribute('stroke-linejoin','round');
  svg.append(path);
  button.append(svg);
  button.addEventListener('click',()=>act({kind:'sortWarehouse'},'全部仓库已整理。'));
  return button;
}

const warehouseIcons={
  weapons:'M3 9h13l2-2h4v3h-5l-3 3h-2l1 4h-3l-1-4H6l-1 2H2V9z M8 7h4',
  ammo:'M5 5l2-2 2 2v13H5z M15 5l2-2 2 2v13h-4z M5 14h4m6 0h4M4 21h6m4 0h6',
  equipment:'M6 4l3-1 1 4h4l1-4 3 1 2 5-2 3v9H6v-9L4 9z M9 14h6v4H9z',
  medical:'M8 6V4h8v2 M3 7h18v13H3z M12 10v7m-3.5-3.5h7',
  keys:'M3 5h18v14H3z M3 9h18 M7 14h4m-4 2h2',
  collectibles:'M12 3l8 4.5v9L12 21l-8-4.5v-9z M4 7.5l8 4.5 8-4.5 M12 12v9 M8 5.25l8 4.5'
};
const warehouseLabel=area=>warehouseCategories[area].label;

function warehouseIcon(area) {
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('aria-hidden','true');
  const path=document.createElementNS(svg.namespaceURI,'path');
  path.setAttribute('d',warehouseIcons[area]);
  svg.append(path);
  return svg;
}

function renderWarehouse() {
  const stock=$('inventory-warehouse');
  const focused=document.activeElement?.dataset.warehouseTab;
  const oldPanel=stock.firstElementChild;
  const oldBody=oldPanel?.querySelector('.inv-compartment-body');
  if (oldBody) warehouseScroll.set(oldPanel.dataset.compartment,[oldBody.scrollLeft,oldBody.scrollTop]);
  const next=panel(activeWarehouse);
  stock.replaceChildren(next);
  const body=next.querySelector('.inv-compartment-body');
  [body.scrollLeft,body.scrollTop]=warehouseScroll.get(activeWarehouse) ?? [0,0];

  const tabs=next.querySelector('.inv-warehouse-tabs');
  const order=data.state.warehouseOrder ?? Object.keys(warehouseCategories);
  const reorder=(area,index)=>{
    const previous=order.indexOf(area);
    if (previous===index || index<0 || index>=order.length) return;
    const updated=order.filter(key=>key!==area);
    updated.splice(index,0,area);
    void act({kind:'reorderWarehouses',order:updated},'仓库顺序已保存。');
  };
  const buttons=order.map(area=>{
    const button=element('button','inv-warehouse-tab');
    button.type='button';
    button.dataset.warehouseTab=area;
    button.title=warehouseLabel(area);
    button.setAttribute('aria-label',button.title);
    button.setAttribute('aria-pressed',String(activeWarehouse===area));
    button.draggable=true;
    button.append(warehouseIcon(area));
    button.addEventListener('click',()=>{
      activeWarehouse=area;
      closeCard();
      renderWarehouse();
    });
    button.addEventListener('keydown',event=>{
      if (event.altKey && ['ArrowUp','ArrowDown'].includes(event.key)) {
        event.preventDefault();
        reorder(area,order.indexOf(area)+(event.key==='ArrowUp' ? -1 : 1));
      }
    });
    button.addEventListener('dragstart',event=>{
      if (!button.draggable || pending) {event.preventDefault();return;}
      draggedWarehouse=area;
      event.dataTransfer.effectAllowed='move';
      event.dataTransfer.setData('text/plain',area);
    });
    button.addEventListener('dragend',()=>{draggedWarehouse=null;});
    button.addEventListener('dragover',event=>{
      const canReorder=draggedWarehouse && draggedWarehouse!==area;
      const canStore=dragging && dragging.item.at.area!==area
        && canPlaceInArea(dragging.definition,area,data.secureAllowed,dragging.item.at,data.warehouses);
      if (pending || (!canReorder && !canStore)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect='move';
      button.classList.add('is-drop-target');
    });
    button.addEventListener('dragleave',()=>button.classList.remove('is-drop-target'));
    button.addEventListener('drop',event=>{
      event.preventDefault();
      button.classList.remove('is-drop-target');
      if (draggedWarehouse) {
        reorder(draggedWarehouse,order.indexOf(area));
        draggedWarehouse=null;
      } else if (dragging && dragging.item.at.area!==area) {
        const {id}=dragging.item;
        finishDrag();
        void act({kind:'storeInWarehouse',area,id},'已存入'+warehouseLabel(area)+'。');
      }
    });
    return button;
  });
  tabs.replaceChildren(...buttons);
  if (focused) buttons.find(button=>button.dataset.warehouseTab===focused)?.focus({preventScroll:true});
}

function panel(area) {
  const block=element('section','inv-compartment');
  const storage=Object.hasOwn(warehouseCategories,area);
  const title=storage?warehouseLabel(area):area==='pockets'?'口袋':slots[area][0];
  const grid=getGrid(data.state.items,defs,area);
  block.dataset.compartment=area;
  const bar=element('header','depot-bar');
  bar.append(element('h2','depot-bar-title',title));
  const actions=element('div','depot-bar-actions');
  if (grid) {
    const used=data.state.items.filter(item=>item.at.area===area).reduce((sum,item)=>{
      const definition=defs.get(item.item);
      return sum+definition.width*definition.height;
    },0);
    const capacity=grid.pattern ? grid.pattern.join('').replaceAll('.','').length : grid.columns*grid.rows;
    actions.append(element('span','depot-bar-count',used+'/'+capacity));
    if (storage) {
      const upgrade=element('button','depot-icon-button inv-upgrade',grid.rows>=warehouseMaxRows?'已满级':'升级');
      upgrade.type='button';
      upgrade.disabled=grid.rows>=warehouseMaxRows;
      upgrade.title=upgrade.disabled?'仓库已升至上限':'增加 '+Math.min(warehouseUpgradeRows,warehouseMaxRows-grid.rows)+' 行';
      upgrade.setAttribute('aria-label',title+upgrade.textContent);
      upgrade.addEventListener('click',()=>act({kind:'upgradeWarehouse',area},title+'已升级。'));
      actions.append(warehouseSortButton(),upgrade);
    }
  }
  if (actions.childElementCount) bar.append(actions);
  const layout=element('div','inv-compartment-body');
  const carriesContainer=area==='rig'||area==='backpack'||area==='secure';
  if (carriesContainer) layout.append(containerTile(area));
  if (grid) layout.append(board(area,grid));
  block.append(bar);
  if (storage) {
    const content=element('div','inv-warehouse-content');
    const tabs=element('nav','inv-warehouse-tabs');
    tabs.id='inventory-warehouse-tabs';
    tabs.setAttribute('aria-label','仓库分类');
    content.append(layout,tabs);
    block.append(content);
  } else block.append(layout);
  return block;
}

function gridCapacity(definition) {
  const grid=definition.grid;
  if (!grid) return null;
  return grid.pattern ? grid.pattern.join('').replaceAll('.','').length : grid.columns*grid.rows;
}
function caliberName(value) {
  if (!value) return null;
  const caliber=String(value).replace(/^ammo/,'');
  return /^(?:\d+[.\d]*(?:x[.\d]+)?)$/i.test(caliber) ? caliber+' mm' : caliber;
}
function cardContent(definition) {
  const attributes=definition.attributes ?? {};
  const source=definition.source ?? {};
  const rows=[];
  const add=(label,value)=>{
    if (value==null || value==='') return;
    rows.push([label,String(value)]);
  };
  let title='物品信息';
  switch (definition.type) {
    case 'rifle': case 'sidearm':
      title='武器参数';
      add('类型',types[definition.type].label);
      add('口径',caliberName(source.caliber));
      add('弹匣容量',source.magazine);
      add('攻击力',attributes.attack);
      add('耐久上限',attributes.durability);
      break;
    case 'melee':
      title='近战参数';
      add('类型','近战武器');
      add('攻击力',attributes.attack);
      break;
    case 'helmet': case 'armor':
      title='防护参数';
      add('防护等级',attributes.protection!=null ? attributes.protection+' 级' : null);
      add('耐久上限',attributes.durability);
      break;
    case 'ammunition':
      title='弹药参数';
      add('口径',source.category);
      add('穿透等级',attributes.penetration!=null ? attributes.penetration+' 级' : null);
      add('伤害倍率',source.damageRatio!=null ? source.damageRatio+'%' : null);
      add('伤害',attributes.damage);
      add('每盒数量',attributes.count);
      break;
    case 'medicine':
      title='药品参数';
      add('分类',source.category || '药品');
      add('耐久容量',source.charge);
      add('使用时间',source.useTime!=null ? source.useTime+' 秒' : null);
      add('使用次数',attributes.uses);
      add('生命恢复',attributes.health);
      add('体力恢复',attributes.stamina);
      break;
    case 'attachment':
      title='配件参数';
      add('分类',source.category || '配件');
      add('操控修正',attributes.handling);
      add('稳定修正',attributes.stability);
      break;
    case 'supply':
      title='补给参数';
      add('分类',source.category || '补给');
      add('体力恢复',attributes.stamina);
      add('使用次数',attributes.uses);
      break;
    case 'repair':
      title='维修参数';
      add('分类',source.category || '维修套件');
      add('维修点数',attributes.repairPoints ?? source.repairPoints);
      add('使用次数',attributes.uses);
      add('使用时间',source.useTime!=null ? source.useTime+' 秒' : null);
      break;
    case 'key':
      title='钥匙信息';
      add('分类',source.category || '钥匙');
      add('使用地点',source.location);
      add('可用次数',attributes.durability);
      break;
    case 'rig': case 'backpack': case 'secure':
      title='容器容量';
      add('类型',types[definition.type].label);
      add('容量',gridCapacity(definition)!=null ? gridCapacity(definition)+' 格' : null);
      break;
    default:
      add('类型',types[definition.type].label);
      add('分类',source.category);
      add('使用地点',source.location);
      break;
  }
  if (definition.grid) add('占用尺寸',definition.width+'×'+definition.height);
  else add('尺寸',definition.width+'×'+definition.height);
  return {title,rows};
}
function closeCard() {
  clearTimeout(detailTimer);
  if (!card) return;
  card.remove();
  card=null;
  document.removeEventListener('pointerdown',cardCleanup?.pointer,true);
  document.removeEventListener('keydown',cardCleanup?.key);
  cardCleanup=null;
}
function positionCard(node,host,left,top) {
  node.style.left=Math.max(4,Math.min(left,host.clientWidth-node.offsetWidth-4))+'px';
  node.style.top=Math.max(4,Math.min(top,host.clientHeight-node.offsetHeight-4))+'px';
}
function makeCardMovable(node,head,host) {
  let move;
  head.addEventListener('pointerdown',event=>{
    if (!event.isPrimary || event.button!==0 || event.target.closest('button')) return;
    const bounds=host.getBoundingClientRect();
    const rect=node.getBoundingClientRect();
    move={
      id:event.pointerId,
      offsetX:(event.clientX-rect.left)*host.offsetWidth/bounds.width,
      offsetY:(event.clientY-rect.top)*host.offsetHeight/bounds.height
    };
    head.setPointerCapture(event.pointerId);
    head.classList.add('is-moving');
    event.preventDefault();
  });
  head.addEventListener('pointermove',event=>{
    if (move?.id!==event.pointerId) return;
    const bounds=host.getBoundingClientRect();
    positionCard(node,host,
      (event.clientX-bounds.left)*host.offsetWidth/bounds.width-move.offsetX,
      (event.clientY-bounds.top)*host.offsetHeight/bounds.height-move.offsetY);
  });
  head.addEventListener('lostpointercapture',event=>{
    if (move?.id!==event.pointerId) return;
    move=null;
    head.classList.remove('is-moving');
  });
}
function openCard(item,anchor) {
  closeCard();
  const definition=defs.get(item.item);
  if (!definition) return;
  const host=$('inventory-screen');
  const node=element('div','depot-detail');
  itemColor(node,definition);
  node.dataset.type=definition.type;
  node.setAttribute('role','dialog');
  node.setAttribute('aria-label',definition.name);
  const head=element('header','depot-detail-head');
  const icon=qualityIcon(definition,14);
  if (icon) head.append(icon);
  const heading=element('div','depot-detail-heading');
  heading.append(element('h2','depot-detail-title',definition.name),element('span','depot-detail-type',itemKind(definition.type)));
  head.append(heading);
  const close=element('button','depot-detail-close','×');
  close.type='button';
  close.setAttribute('aria-label','关闭物品介绍');
  close.addEventListener('click',()=>{ closeCard(); anchor.focus({preventScroll:true}); });
  head.append(close);
  const media=element('div','depot-detail-media');
  if (definition.image) {
    const image=new Image();
    setGameImage(image, definition.image, 'item:' + definition.id);
    image.alt='';
    image.draggable=false;
    media.append(image);
  } else media.append(element('span','inv-symbol',itemKind(definition.type)));
  if (definition.value>0) {
    const value=element('div','depot-detail-value');
    const coin=new Image();
    setGameImage(coin, 'icons/gold-icon.png');
    coin.alt=currencyName;
    coin.width=14;
    coin.height=14;
    coin.draggable=false;
    value.append(coin,element('span',null,formatter.format(definition.value)));
    media.append(value);
  }
  if (definition.source?.weight!=null) {
    media.append(element('div','depot-detail-weight',definition.source.weight+' kg'));
  }
  const body=element('div','depot-detail-body');
  const content=cardContent(definition);
  body.append(element('div','depot-detail-section',content.title));
  const facts=element('dl','depot-detail-facts');
  for (const [label,value] of content.rows) {
    const row=element('div','depot-detail-row');
    row.append(element('dt',null,label),element('dd',null,value));
    facts.append(row);
  }
  body.append(facts);
  node.append(head,media,body);
  host.append(node);
  card=node;
  const hostRect=host.getBoundingClientRect();
  const scale=hostRect.width/host.offsetWidth;
  const rect=anchor.getBoundingClientRect();
  let left=(rect.right-hostRect.left)/scale+8;
  const top=(rect.top-hostRect.top)/scale;
  if (left+node.offsetWidth>host.clientWidth-4) left=(rect.left-hostRect.left)/scale-node.offsetWidth-8;
  if (TOUCH_DRAG_ENABLED) positionCard(node,host,(host.clientWidth-node.offsetWidth)/2,(host.clientHeight-node.offsetHeight)/2);
  else positionCard(node,host,left,top);
  makeCardMovable(node,head,host);
  const pointer=event=>{
    if (card && !card.contains(event.target)) closeCard();
  };
  const key=event=>{
    if (event.key==='Escape') {
      event.stopPropagation();
      closeCard();
      anchor.focus({preventScroll:true});
    }
  };
  cardCleanup={pointer,key};
  document.addEventListener('pointerdown',pointer,true);
  document.addEventListener('keydown',key);
  close.focus({preventScroll:true});
}

function render({market=true}={}) {
  if (dragging || touchDrag) finishDrag();
  closeItemMenu();
  closeCard();
  const hover=data.itemHover ?? defaultItemHover;
  const screen=$('inventory-screen');
  const itemGap=TOUCH_DRAG_ENABLED ? data.mobileItemGap ?? defaultMobileItemGap : data.itemGap ?? defaultItemGap;
  screen.style.setProperty('--inv-item-inset',itemGap/2+'px');
  screen.style.setProperty('--inv-item-hover-brightness',hover.brightness);
  screen.style.setProperty('--inv-item-hover-border',hover.borderWidth+'px');
  defs=new Map(data.definitions.map(item=>[item.id,item]));
  let columns=5, gapColumns=4; // 口袋为 5 格独立分区
  for (const {type,grid} of data.definitions) {
    if (!grid || !['rig','backpack','secure'].includes(type)) continue;
    const blocks=containerBlocks(grid);
    const width=blocks?.length ? Math.max(...blocks.map(block=>block.x+block.width)) : grid.columns;
    columns=Math.max(columns,width);
    if (blocks?.length>1 || blocks?.[0]?.x) gapColumns=Math.max(gapColumns,width-1);
  }
  const containerGap=data.containerGap ?? defaultContainerGap;
  screen.style.setProperty('--inv-carried-cols',columns);
  screen.style.setProperty('--inv-carried-gaps',gapColumns*containerGap+'px');
  screen.style.setProperty('--inv-container-gap',containerGap+'px');
  if (TOUCH_DRAG_ENABLED) {
    // 手机端：左侧合并成一个滚动区（六格装备 + 胸挂/口袋/背包/安全箱），右侧纯仓库
    const side=element('div','inv-side');
    const equipGrid=element('div','inv-equip-grid');
    for (const slot of ['helmet','armor','sidearm','melee','primary','secondary']) equipGrid.append(equip(slot));
    side.append(equipGrid,...carriedAreas.map(area=>panel(area)));
    const region=$('inventory-equips');
    const scroll=region.scrollTop;
    region.replaceChildren(side);
    region.scrollTop=scroll;
    $('inventory-carried').replaceChildren();
  } else {
    const equipNodes=['helmet','armor','sidearm','melee','primary','secondary'].map(equip);
    equipNodes.push(panel('secure'));
    const carriedNodes=carriedAreas.filter(area=>area!=='secure').map(panel);
    for(const [id,nodes] of [
      ['inventory-equips',equipNodes],
      ['inventory-carried',carriedNodes]
    ]) {
      const region=$(id);
      const scroll=region.scrollTop;
      region.replaceChildren(...nodes);
      region.scrollTop=scroll;
    }
  }
  renderWarehouse();
  if (Number.isSafeInteger(data.state.balance)) $('coins').textContent=formatter.format(data.state.balance);
  if (market) marketView.render();
}

async function act(action,success) {
  if (!data || pending) return;
  pending=true;
  const previous=data;
  const moving=action.kind==='move';
  const sorting=action.kind==='sortWarehouse';
  const market=!moving&&!sorting&&!['upgradeWarehouse','reorderWarehouses','storeInWarehouse'].includes(action.kind);
  const preview=moving && action.area && data.state.items.find(item=>item.id===action.id);
  let previewItems;
  if (preview) {
    const {area,x,y,rotated}=action;
    previewItems=data.state.items.map(item=>item===preview ? {...item,at:{area,x,y,rotated}} : item);
    data={...data,state:{...data.state,items:previewItems}};
    render({market:false});
  }
  try{
    const response=await fetch('/api/inventory',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({...action,revision:previous.state.revision})});
    const result=await response.json();
    if(response.status===409 && result.state) {
      data=result;
      render({market});
    }
    if(!response.ok) throw new Error(result.error);
    data=result;
    if (!preview || JSON.stringify(result.state.items)!==JSON.stringify(previewItems)) render({market});
    if (sorting) {
      warehouseScroll.clear();
      const body=$('inventory-warehouse').querySelector('.inv-compartment-body');
      body.scrollTop=0;
      body.scrollLeft=0;
    }
    message(typeof success==='function' ? success(result) : success);
  } catch(error){
    if (preview && data.state.revision===previous.state.revision) {
      data=previous;
      render({market:false});
    }
    message(error.message||'操作未保存，请重试。',{error:true});
  }
  finally{pending=false;}
}

function moveTo(item,target) {
  finishDrag();
  if (target.slot ? target.slot===item.at.slot
    : target.area===item.at.area && target.x===item.at.x && target.y===item.at.y && target.rotated===!!item.at.rotated) return;
  void act({kind:'move',id:item.id,...target},'');
}

document.addEventListener('dragover',event=>{
  if (dragging && !event.target.closest('#inventory-screen .inv-grid, #inventory-screen [data-slot]')) clearDropMarkers();
});

export function openInventory() {
  if (loading) return loading;
  loading=(async()=>{
    try{
      const response=await fetch('/api/inventory');
      if(!response.ok)throw new Error();
      const latest=await response.json();
      if (!data || latest.state.revision>=data.state.revision) data=latest;
      render();
      message('');
    }catch{message('仓库加载失败，切换界面后重试。');}
    finally{loading=undefined;}
  })();
  return loading;
}

export async function openMarket() {
  if (!data) await openInventory();
  if (!$('market-screen').hidden) await marketView.open();
}

export function closeMarket() {
  marketView.close();
}

export function currentBalance() {
  return data?.state.balance;
}

const marketView=createMarketView({
  inventory:()=>data,
  applyInventory(next) {
    if (!data || next.state.revision>=data.state.revision) {
      data=next;
      render({market:false});
    }
  },
  decorate:itemColor
});
