import {gameImage, setGameImage} from './game-assets.js';
import {types,slots,wornSlots,carriedAreas,mainWarehouse,isStorageArea,inventoryGrid,itemSize,qualityOf,defaultQualityColors,qualityInk as QUALITY_INK,qualityBackground,containerBlocks,defaultContainerGap,defaultItemGap,defaultMobileItemGap,defaultItemHover,currencyName,formatCoins,canPlaceInArea,firstFree,gridDragTarget,gridMovePlan,relocate,itemDescription,defaultItemActions,isBound} from './inventory-model.js';
import {createMarketView} from './market-ui.js';
import {showToast as message} from './toast.js';
import {bindItemMenu,closeItemMenu} from './item-menu.js';

const $=id=>document.getElementById(id);
const cellLength=count=>'calc('+count+' * var(--inv-cell-size, 56px))';
const SINGLE_CLICK_DELAY=500;
let data;
let raidMode=false;
let inventoryEpoch=0;
const inventoryEndpoint=()=>raidMode?'/api/raid/bag':'/api/inventory';
export async function setRaidInventory(active){$('inventory-warehouse').setAttribute('aria-label',active?'局内搜索容器':'大厅仓库');inventoryEpoch++;pending=false;raidMode=active;data=undefined;loading=undefined;finishDrag();activeWarehouse=mainWarehouse;warehouseScroll.clear();return openInventory();}
let defs=new Map();
let dragging=null;
let dropMarker=null;
let pending=false;
let loading;
let card;
let cardCleanup;
let detailTimer;
let activeWarehouse=mainWarehouse;
let expansionManager;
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
const getGrid=(items,definitions,area)=>(raidMode&&area==='main'?data.containerGrid:inventoryGrid(data.state.warehouseUpgrades)(items,definitions,area));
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
  const actionUpdates=new BroadcastChannel('inventory-item-actions');
  actionUpdates.addEventListener('message',event=>{
    if (!data || !event.data?.actions) return;
    data.itemActions=event.data.actions;
    closeItemMenu();
  });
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
}
function clearTouchTargets() {
  for (const node of document.querySelectorAll('#inventory-screen .inv-drop-ok, #inventory-screen .inv-drop-no, #inventory-screen .is-drop-target')) {
    node.classList.remove('inv-drop-ok','inv-drop-no','is-drop-target');
  }
  for (const tab of document.querySelectorAll('#inventory-screen [data-warehouse-drop]')) delete tab.dataset.warehouseDrop;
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
  const tab=hit.closest('[data-warehouse-tab]');
  if (tab) return {kind:'tab',node:tab};
  const slot=hit.closest('[data-slot]');
  if (slot) return {kind:'slot',node:slot};
  const grid=hit.closest('.inv-grid');
  if (grid) return {kind:'grid',node:grid,block:grid._invBlock};
  return null;
}
function clearTouchHover(state) {
  if (state.hoverSlot) state.hoverSlot.classList.remove('inv-drop-ok','inv-drop-no');
  if (state.hoverGrid) clearDropMarkers();
  state.hoverGrid=state.hoverSlot=null;
}
function updateTouchTarget(state,x,y) {
  moveDragGhost(state,dragging.rotated);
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
    if (result) {
      showGridMarker(target.node,result);
      moveDragGhost(state,result.valid ? result.at.rotated : dragging.rotated);
    }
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
  clearTouchHover(state);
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

function moveDragGhost(state,rotated) {
  if (!state.ghost) return;
  const angle=(Number(rotated)-Number(!!dragging.item.at.rotated))*90;
  state.ghost.style.transform='translate3d('+state.lastX+'px,'+state.lastY+'px,0) rotate('+angle+'deg) translate('+(-state.grabX)+'px,'+(-state.grabY)+'px)';
}

function acceptsWarehouseDrop(area) {
  if (dragging.tabChecks.has(area)) return dragging.tabChecks.get(area);
  const {item,definition}=dragging;
  if (isEmptyExpansionSlot(area)) return definition.type==='expansion' && !!item.at.area;
  const valid=item.at.area!==area && !(item.at.slot && hasContents(item))
    && canPlaceInArea(definition,area,data.secureAllowed,item.at,data.warehouses)
    && (!!firstFree(data.state.items,defs,item,area,dragging.rotated,getGrid)
      || !!firstFree(data.state.items,defs,item,area,!dragging.rotated,getGrid));
  dragging.tabChecks.set(area,valid);
  return valid;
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
    item,definition,button:state.button,slotChecks:new Map(),tabChecks:new Map(),rotated:!!item.at.rotated,
    grabX:Math.floor(state.grabX/rect.width*width),
    grabY:Math.floor(state.grabY/rect.height*height),
    touch:state
  };
  state.button.classList.add('dragging');
  suppressClickUntil=Date.now()+(state.isTouch ? 600 : 80);
  const ghost=element('div','inv-drag-icon');
  ghost.setAttribute('aria-hidden','true');
  ghost.style.width=rect.width+'px';
  ghost.style.height=rect.height+'px';
  const icon=state.button.querySelector('img');
  if (icon) ghost.append(icon.cloneNode());
  if (icon?.classList.contains('inv-rotated')) {
    ghost.style.setProperty('--icon-width',rect.height+'px');
    ghost.style.setProperty('--icon-height',rect.width+'px');
  }
  document.body.append(ghost);
  state.ghost=ghost;
  document.body.classList.add('inv-touch-dragging');
  for (const tab of document.querySelectorAll('#inventory-screen [data-warehouse-tab]')) {
    tab.dataset.warehouseDrop=acceptsWarehouseDrop(tab.dataset.warehouseTab) ? 'allowed' : 'blocked';
  }
  if (state.isTouch) {
    try { navigator.vibrate?.(12); } catch {}
  }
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
    if (!state.isTouch || dx>dy) startTouchDrag(state);
    else cancelTouchDrag();
    return;
  }
  event.preventDefault();
  updateTouchTarget(state,event.clientX,event.clientY);
  queueTouchScroll(state);
}
function handleTouchEnd(event,state) {
  if (event.pointerId!==state.id) return;
  if (event.type==='pointercancel' || $('inventory-screen').hidden) {
    lastTouchTap=undefined;
    finishDrag();
    return;
  }
  state.lastX=event.clientX;
  state.lastY=event.clientY;
  if (!state.active) {
    cancelTouchDrag();
    if (state.isTouch) {
      suppressClickUntil=Date.now()+600;
      if (!state.menuOpened) tapTouchItem(state);
    }
    return;
  }
  suppressClickUntil=Date.now()+(state.isTouch ? 600 : 80);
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
    if (!pending && acceptsWarehouseDrop(area)) {
      const id=item.id;
      const draggingRotation=dragging.rotated;
      finishDrag();
      if (isEmptyExpansionSlot(area)) void installExpansionItem(id,area);
      else void act({kind:'storeInWarehouse',area,id,rotated:draggingRotation},'已存入'+warehouseLabel(area)+'。');
      return;
    }
  }
  finishDrag();
}
function quickUseItem(item) {
  closeCard();
  if (dragging || pending) return;
  closeItemMenu();
  if (defs.get(item.item)?.type==='expansion') openExpansionManager();
  else void act({kind:'quickUse',id:item.id,area:activeWarehouse},result=>result.itemAction==='equip' ? '已装备。' : '已转移。');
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
  const isTouch=event.pointerType!=='mouse';
  if ((isTouch && !TOUCH_DRAG_ENABLED) || pending || $('inventory-screen').hidden) return;
  if (!event.isPrimary || event.button!==0) return;
  cancelTouchDrag();
  clearTimeout(detailTimer);
  const state={
    id:event.pointerId,button,item,isTouch,
    startX:event.clientX,startY:event.clientY,
    lastX:event.clientX,lastY:event.clientY,
    timer:0,scrollFrame:0,active:false,ghost:null,grabX:0,grabY:0,
    hoverGrid:null,hoverSlot:null
  };
  state.preventScroll=ev=>{ if (state.active && ev.cancelable) ev.preventDefault(); };
  state.onMove=event=>handleTouchMove(event,state);
  state.onEnd=event=>handleTouchEnd(event,state);
  if (isTouch) state.timer=setTimeout(()=>{
    if (!button.isConnected || pending || $('inventory-screen').hidden) return;
    lastTouchTap=undefined;
    state.menuOpened=true;
    showMenu(state.lastX,state.lastY);
  },TOUCH_MENU_DELAY);
  touchDrag=state;
  if (isTouch) document.addEventListener('touchmove',state.preventScroll,{passive:false});
  window.addEventListener('pointermove',state.onMove,{passive:false});
  window.addEventListener('pointerup',state.onEnd);
  window.addEventListener('pointercancel',state.onEnd);
}
function showBinding(node,item) {
  if (!isBound(item)) return;
  const marker=element('span','inv-bound-mark');
  const icon=lockIcon(true);
  marker.title='已绑定，仅可出售给特勤处';
  marker.setAttribute('role','img');
  marker.setAttribute('aria-label','已绑定');
  marker.append(icon);
  node.append(marker);
  const label=node.getAttribute('aria-label');
  if (label) node.setAttribute('aria-label',label+'，已绑定');
}
function itemMenuActions(item,expansionManagerOnly=false) {
  const definition=defs.get(item.item);
  const enabled=(data.itemActions ?? defaultItemActions)[definition.type];
  const actions=[
    ...(definition.type==='expansion' && !item.at.slot ? [{id:'install',run:()=>installExpansionFromMenu(item)}] : []),
    ...(!wornSlots.includes(item.at.slot)&&wornSlots.some(slot=>slots[slot][1]===definition.type)
      ? [{id:'equip',run:()=>act({kind:'equip',id:item.id},'已装备。')}] : []),
    {id:'transfer',run:()=>act({kind:'transfer',id:item.id,area:activeWarehouse},'已转移。')},
    {id:'sell',run:()=>marketView.openWarehouseSale(definition,item)}
  ];
  return actions.filter(({id})=>(!raidMode||!['sell','install'].includes(id))&&enabled.includes(id)&&(!expansionManagerOnly || id==='sell'))
    .map(action=>({...action,disabled:pending}));
}
function attachItem(button,item) {
  button.dataset.instance=item.id;
  showBinding(button,item);
  const showMenu=bindItemMenu(button,()=>itemMenuActions(item),{beforeOpen:closeCard});
  button.addEventListener('dragstart',event=>event.preventDefault());
  button.addEventListener('pointerdown',event=>beginTouchPress(event,button,item,showMenu));
  button.addEventListener('contextmenu',event=>{
    if (!touchDrag?.isTouch || touchDrag.button!==button) return;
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

function lockIcon(filled=false) {
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('aria-hidden','true');
  const path=document.createElementNS('http://www.w3.org/2000/svg','path');
  if (filled) {
    path.setAttribute('d','M6.5 10V7a5.5 5.5 0 0 1 11 0v3H18a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Zm2.5 0h6V7a3 3 0 0 0-6 0Z');
    path.setAttribute('fill','currentColor');
    path.setAttribute('fill-rule','evenodd');
  } else {
    svg.setAttribute('class','slot-lock');
    path.setAttribute('d','M7 10V7a5 5 0 0 1 10 0v3M5.5 10h13A1.5 1.5 0 0 1 20 11.5v8A1.5 1.5 0 0 1 18.5 21h-13A1.5 1.5 0 0 1 4 19.5v-8A1.5 1.5 0 0 1 5.5 10z');
    path.setAttribute('fill','none');
    path.setAttribute('stroke','currentColor');
    path.setAttribute('stroke-width','1.6');
  }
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
  return tile;
}

function gridTarget(marker,area,block,event) {
  const rect=marker.getBoundingClientRect();
  const cell=marker.firstElementChild.getBoundingClientRect();
  const hoverX=Math.floor((event.clientX-rect.left)/cell.width);
  const hoverY=Math.floor((event.clientY-rect.top)/cell.height);
  return gridDragTarget(data.state.items,defs,dragging,area,block,hoverX,hoverY,data.secureAllowed,
    {getGrid,warehouses:data.warehouses});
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
      image.style.width='calc('+cellLength(itemHeight)+' - 9 * var(--m-u, 1px))';
      image.style.height='calc('+cellLength(itemWidth)+' - 9 * var(--m-u, 1px))';
    }
    tile.append(image,nameBlock(definition));
    const meta=metaNode(definition);
    if (meta) tile.append(meta);
    attachItem(tile,item);
    marker.append(tile);
  }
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
  wrapper.style.setProperty('--gap',`calc(${data.containerGap ?? defaultContainerGap} * var(--m-u, 1px))`);
  for (const block of blocks) {
    const part=gridPart(area,grid,block);
    part.style.setProperty('--block-x',block.x);
    part.style.setProperty('--block-y',block.y);
    wrapper.append(part);
  }
  return wrapper;
}

function warehouseSortButton() {
  const button=element('button','inv-warehouse-tab inv-warehouse-sort');
  button.type='button';
  button.disabled=!data.state.items.some(item=>isStorageArea(item.at.area));
  button.title='一键整理全部仓库';
  button.setAttribute('aria-label',button.title);
  button.append(warehouseIcon('sort'));
  button.addEventListener('click',()=>act({kind:'sortWarehouse'},'全部仓库已整理。'));
  return button;
}

const warehouseLabel=area=>data.warehouses[area].label;
const isEmptyExpansionSlot=area=>data.expansionSlots.includes(area) && !Object.hasOwn(data.warehouses,area);

function installExpansionItem(id,slot) {
  return act({kind:'installExpansion',id,slot},'扩容箱已安装。');
}

function installExpansionFromMenu(item) {
  const slot=data.expansionSlots.find(isEmptyExpansionSlot);
  return slot && item.at.area ? installExpansionItem(item.id,slot) : openExpansionManager();
}

const filledWarehouseSymbols={
  main:'M2 9.5 12 3l10 6.5V21h-4v-9H6v9H2Zm6 4.5h8v2H8Zm0 4h8v3H8Z',
  weapons:'M2 5h20v6h-7l-2 5H9l-2 4H2l3-9H2Zm8 6-.7 3h2.2l1.2-3Z',
  equipment:'M8 3l2 5h4l2-5 4 2v5l-2 3v8H6v-8l-2-3V5Zm1 11v4h6v-4Z',
  ammo:'M4 8l3-5 3 5v13H4Zm10 0 3-5 3 5v13h-6ZM4 16h6v2H4Zm10 0h6v2h-6Z',
  medical:'M7 4h10v4h3a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2h3Zm2 2v2h6V6Zm2 5v2H9v2h2v2h2v-2h2v-2h-2v-2Z',
  keys:'M8 3a5 5 0 0 1 4.5 7.2l2 2 2-2 2 2-2 2 1.3 1.3 2-2 2.2 2.2-2 2 1.2 1.2-2.3 2.3-8.6-8.6A5 5 0 1 1 8 3Zm0 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z',
  collectibles:'M12 2 21 8l-9 5-9-5ZM3 10l8 5v7l-8-5Zm18 0v7l-8 5v-7Z',
  expansion:'M2 5h20v5H2Zm2 7h16v9H4Zm5 2v2h6v-2Z'
};
const warehouseSymbols={
  sort:'M3 5h11M3 10h8M3 15h5M18 6v12m-4-4 4 4 4-4',
  settings:'M10 3h4l.8 2.7 2 .9 2.5-1.3 2 3.4-1.9 2v2.6l1.9 2-2 3.4-2.5-1.3-2 .9L14 21h-4l-.8-2.7-2-.9-2.5 1.3-2-3.4 1.9-2v-2.6l-1.9-2 2-3.4 2.5 1.3 2-.9z M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  trash:'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7m4-7v7',
  empty:'M7 12h10m-5-5v10',
  more:'M9 12h6m-3-3v6M3 7V3h4m10 0h4v4m0 10v4h-4m-10 0H3v-4'
};
const expansionIconTypes={
  weapons:['rifle','sidearm','melee','attachment'], equipment:['helmet','armor','rig','backpack','secure'],
  ammo:['ammunition'], medical:['medicine','repair','supply'], keys:['key'], collectibles:['mandel','collectible']
};

function warehouseIcon(name) {
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('aria-hidden','true');
  const path=document.createElementNS(svg.namespaceURI,'path');
  const filled=filledWarehouseSymbols[name];
  path.setAttribute('d',filled ?? warehouseSymbols[name]);
  if (filled) {
    svg.setAttribute('class','inv-warehouse-symbol');
    path.setAttribute('fill-rule','evenodd');
  }
  svg.append(path);
  return svg;
}

function expansionIconName(allowed=[]) {
  let best='expansion', matches=0;
  for (const [icon,types] of Object.entries(expansionIconTypes)) {
    const count=types.filter(type=>allowed.includes(type)).length;
    if (count>matches) {best=icon;matches=count;}
  }
  return best;
}

function warehouseButton(area,index) {
  const button=element('button','inv-warehouse-tab');
  button.type='button';
  button.dataset.warehouseTab=area;
  const empty=isEmptyExpansionSlot(area);
  button.title=empty ? '扩容槽位 '+(index+1)+' · 空置' : warehouseLabel(area);
  button.setAttribute('aria-label',button.title);
  if (empty) {
    button.classList.add('inv-warehouse-empty');
    button.dataset.warehouseIcon='empty';
    button.setAttribute('aria-haspopup','dialog');
    button.append(warehouseIcon('empty'));
    button.addEventListener('click',openExpansionManager);
    return button;
  }
  button.setAttribute('aria-pressed',String(activeWarehouse===area));
  const icon=area===mainWarehouse ? 'main' : expansionIconName(data.warehouses[area].allowed);
  button.dataset.warehouseIcon=icon;
  button.append(warehouseIcon(icon));
  button.addEventListener('click',()=>{
    activeWarehouse=area;
    closeCard();
    renderWarehouse();
  });
  return button;
}

function expansionControl() {
  const label='扩容箱管理';
  const button=element('button','inv-warehouse-tab inv-expansion-control');
  button.type='button';
  button.title=label;
  button.setAttribute('aria-label',label);
  button.setAttribute('aria-haspopup','dialog');
  button.append(warehouseIcon('settings'));
  button.addEventListener('click',openExpansionManager);
  return button;
}

function expansionCard(unit,definition) {
  const card=element('div','inv-expansion-card');
  card.dataset.expansionCard=unit.id;
  itemColor(card,definition);
  const art=element('span','inv-expansion-art');
  art.append(visual(definition));
  const details=element('span','inv-expansion-detail');
  const title=element('strong','',definition.name);
  title.title=definition.name;
  const meta=element('span','inv-expansion-meta');
  const money=element('span','inv-expansion-money');
  const coin=element('img');
  coin.alt=currencyName;
  coin.draggable=false;
  setGameImage(coin,'icons/gold-icon.png');
  money.append(coin,formatCoins(definition.value));
  const {columns,rows}=definition.grid;
  meta.append(element('span','',columns+'×'+rows),money);
  details.append(title,meta);
  card.append(art,details);
  showBinding(art,unit);
  card.tabIndex=0;
  card.setAttribute('aria-label',definition.name+(isBound(unit) ? '，已绑定' : ''));
  bindItemMenu(card,()=>itemMenuActions(unit,true));
  return card;
}

function expansionDropAction(id,slot,target,trash) {
  if (!target) return null;
  if (target===trash) return {kind:'uninstallExpansion',slot,id};
  if (target.dataset.expansionBox) return {kind:'replaceExpansion',slot,id:target.dataset.expansionBox,replaces:id};
  const destination=target.dataset.expansionSlot;
  if (slot) return {kind:'moveExpansion',slot:destination,id};
  if (target.dataset.installedBox) return {kind:'replaceExpansion',slot:destination,id,replaces:target.dataset.installedBox};
  return {kind:'installExpansion',slot:destination,id};
}

function bindExpansionDrag(dialog,content,trash,change) {
  let drag;
  let suppressClick=false;
  function clear() {
    if (!drag) return;
    drag.card.classList.remove('is-lifted');
    drag.target?.classList.remove('is-drop-target');
    drag.ghost?.remove();
    trash.hidden=true;
    drag=null;
  }
  dialog.addEventListener('pointerdown',event=>{
    suppressClick=false;
    if (drag || pending || event.button!==0) return;
    const card=event.target.closest('[data-expansion-card]');
    if (!card) return;
    drag={card,slot:card.closest('[data-expansion-slot]')?.dataset.expansionSlot,id:card.dataset.expansionCard,
      x:event.clientX,y:event.clientY,pointer:event.pointerId,rect:card.getBoundingClientRect()};
    dialog.setPointerCapture(event.pointerId);
  });
  dialog.addEventListener('pointermove',event=>{
    if (!drag || drag.pointer!==event.pointerId) return;
    if (!drag.ghost) {
      if (Math.hypot(event.clientX-drag.x,event.clientY-drag.y)<6) return;
      suppressClick=true;
      drag.ghost=drag.card.cloneNode(true);
      drag.ghost.classList.add('inv-expansion-ghost');
      drag.ghost.setAttribute('aria-hidden','true');
      drag.ghost.style.width=drag.rect.width+'px';
      drag.ghost.style.height=drag.rect.height+'px';
      drag.card.classList.add('is-lifted');
      dialog.append(drag.ghost);
      if (drag.slot) trash.hidden=false;
    }
    event.preventDefault();
    const x=event.clientX+drag.rect.left-drag.x;
    const y=event.clientY+drag.rect.top-drag.y;
    drag.ghost.style.transform='translate3d('+x+'px,'+y+'px,0)';
    const hit=document.elementFromPoint(event.clientX,event.clientY);
    const list=hit?.closest('.inv-expansion-list');
    if (list) {
      const rect=list.getBoundingClientRect();
      if (event.clientY<rect.top+22) list.scrollTop-=14;
      if (event.clientY>rect.bottom-22) list.scrollTop+=14;
    }
    const strip=drag.slot && trash.getBoundingClientRect();
    const onTrash=strip && event.clientX>=strip.left && event.clientX<strip.right
      && event.clientY>=strip.top && event.clientY<strip.bottom;
    const target=onTrash ? trash : hit?.closest(drag.slot ? '[data-expansion-box],[data-expansion-slot]' : '[data-expansion-slot]');
    drag.target?.classList.remove('is-drop-target');
    drag.target=target?.dataset.expansionSlot===drag.slot && target!==trash && !target?.dataset.expansionBox ? null : target;
    drag.target?.classList.add('is-drop-target');
  });
  dialog.addEventListener('pointerup',event=>{
    if (!drag || drag.pointer!==event.pointerId) return;
    const {target,slot,id,ghost,card}=drag;
    const action=expansionDropAction(id,slot,target,trash);
    const positions=action && new Map([...content.querySelectorAll('[data-expansion-card]')]
      .map(card=>[card.dataset.expansionCard,(card.dataset.expansionCard===id ? ghost : card).getBoundingClientRect()]));
    if (!action) {clear();return;}
    target.classList.remove('is-drop-target');
    trash.hidden=true;
    drag=null;
    void change(action,positions).finally(()=>{
      card.classList.remove('is-lifted');
      ghost.remove();
    });
  });
  dialog.addEventListener('pointercancel',clear);
  dialog.addEventListener('lostpointercapture',clear);
  dialog.addEventListener('close',clear);
  dialog.addEventListener('click',event=>{
    if (!suppressClick) return;
    suppressClick=false;
    if (event.detail) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  },true);
}

function openExpansionManager() {
  const dialog=element('dialog','inv-expansion-dialog');
  const heading=element('h2','','扩容箱管理');
  heading.id='inv-expansion-title';
  dialog.setAttribute('aria-labelledby',heading.id);
  const close=element('button','inv-expansion-close','×');
  close.type='button';
  close.setAttribute('aria-label','关闭扩容箱管理');
  close.addEventListener('click',()=>dialog.close());
  const header=element('header','inv-expansion-header');
  header.append(heading,close);
  const content=element('div','inv-expansion-columns');
  const trash=element('div','inv-expansion-trash');
  trash.hidden=true;
  trash.setAttribute('aria-label','拖到这里卸载');
  trash.append(warehouseIcon('trash'));
  dialog.append(header,content,trash);
  document.body.append(dialog);
  let positions;
  const notices={installExpansion:'扩容箱已安装。',uninstallExpansion:'扩容箱已放回主仓库。',
    moveExpansion:'扩容箱槽位已更新。',replaceExpansion:'扩容箱已更换。'};
  async function change(action,from) {
    if (pending) return;
    positions=from;
    await act(action,notices[action.kind]);
    positions=undefined;
  }
  function section(title) {
    const panel=element('section','inv-expansion-panel');
    const list=element('div','inv-expansion-list');
    panel.append(element('h3','',title),list);
    return {panel,list};
  }
  function update() {
    const available=data.state.items.filter(unit=>Object.hasOwn(data.warehouses,unit.at.area)
      && defs.get(unit.item)?.type==='expansion');
    const slots=data.expansionSlots;
    const owned=available.length+slots.filter(slot=>data.warehouses[slot]).length;
    const inventory=section('扩容箱（已拥有 '+owned+'）');
    const placements=section('扩容槽位（已解锁 '+slots.length+'）');
    if (!available.length) {
      const empty=element('div','inv-expansion-empty');
      const buy=element('button','inv-expansion-buy','去交易行购买');
      buy.type='button';
      buy.addEventListener('click',()=>{
        dialog.close();
        marketView.browseCategory('expansion');
        document.querySelector('[data-screen="market"]')?.click();
      });
      empty.append(element('p','','暂无可安装的扩容箱'),buy);
      inventory.list.append(empty);
    }
    for (const unit of available) {
      const card=expansionCard(unit,defs.get(unit.item));
      card.dataset.expansionBox=unit.id;
      inventory.list.append(card);
    }
    for (const [index,slot] of slots.entries()) {
      const box=data.warehouses[slot];
      const row=element('div','inv-expansion-slot');
      row.dataset.expansionSlot=slot;
      if (box) {
        row.dataset.installedBox=box.id;
        const unit=data.state.items.find(item=>item.id===box.id);
        row.append(expansionCard(unit,defs.get(unit.item)));
      } else row.append(element('span','','扩容仓库'+(index+1)));
      placements.list.append(row);
    }
    const more=element('button','inv-expansion-slot inv-expansion-more');
    const moreLabel='前往部门任务，解锁更多扩容槽';
    more.type='button';
    more.setAttribute('aria-label',moreLabel);
    more.append(warehouseIcon('more'),element('span','',moreLabel));
    more.addEventListener('click',()=>{
      dialog.close();
      document.querySelector('[data-screen="division"]')?.click();
    });
    placements.list.append(more);
    const scroll=[...content.querySelectorAll('.inv-expansion-list')].map(list=>list.scrollTop);
    content.replaceChildren(inventory.panel,placements.panel);
    [inventory.list,placements.list].forEach((list,index)=>{list.scrollTop=scroll[index] ?? 0;});
    if (positions && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      for (const card of content.querySelectorAll('[data-expansion-card]')) {
        const previous=positions.get(card.dataset.expansionCard);
        if (!previous) continue;
        const next=card.getBoundingClientRect();
        if (previous.left===next.left && previous.top===next.top) continue;
        const overlay=card.cloneNode(true);
        overlay.classList.add('inv-expansion-ghost');
        overlay.setAttribute('aria-hidden','true');
        overlay.style.width=next.width+'px';
        overlay.style.height=next.height+'px';
        card.classList.add('is-lifted');
        dialog.append(overlay);
        const transform=rect=>'translate3d('+rect.left+'px,'+rect.top+'px,0)';
        const animation=overlay.animate([{transform:transform(previous)},{transform:transform(next)}],
          {duration:240,easing:'cubic-bezier(.2,.85,.27,1)',fill:'both'});
        animation.finished.catch(()=>{}).finally(()=>{
          overlay.remove();
          card.classList.remove('is-lifted');
        });
      }
    }
    positions=undefined;
  }
  expansionManager={update};
  bindExpansionDrag(dialog,content,trash,change);
  let outside=false;
  function isOutside(event) {
    const rect=dialog.getBoundingClientRect();
    return event.target===dialog && (event.clientX<rect.left || event.clientX>rect.right
      || event.clientY<rect.top || event.clientY>rect.bottom);
  }
  dialog.addEventListener('pointerdown',event=>{outside=isOutside(event);});
  dialog.addEventListener('click',event=>{if (outside && isOutside(event)) dialog.close();});
  dialog.addEventListener('close',()=>{expansionManager=undefined;dialog.remove();});
  dialog.showModal();
  update();
  close.focus();
}

function renderWarehouse() {
  const stock=$('inventory-warehouse');
  const focused=document.activeElement?.dataset.warehouseTab;
  const sortFocused=document.activeElement?.classList.contains('inv-warehouse-sort');
  const oldPanel=stock.firstElementChild;
  const oldBody=oldPanel?.querySelector('.inv-compartment-body');
  const tabsScroll=oldPanel?.querySelector('.inv-warehouse-tabs')?.scrollTop ?? 0;
  if (oldBody) warehouseScroll.set(oldPanel.dataset.compartment,[oldBody.scrollLeft,oldBody.scrollTop]);
  if (!Object.hasOwn(data.warehouses,activeWarehouse)) activeWarehouse=mainWarehouse;
  const next=panel(activeWarehouse);
  stock.replaceChildren(next);
  const body=next.querySelector('.inv-compartment-body');
  [body.scrollLeft,body.scrollTop]=warehouseScroll.get(activeWarehouse) ?? [0,0];

  const tabs=next.querySelector('.inv-warehouse-tabs');
  const main=warehouseButton(mainWarehouse);
  const expansionTabs=data.expansionSlots.map(warehouseButton);
  const sort=warehouseSortButton();
  const divider=()=>{
    const line=element('span','inv-warehouse-divider');
    line.setAttribute('aria-hidden','true');
    return line;
  };
  if(raidMode){tabs.replaceChildren();return;}
  tabs.replaceChildren(main,divider(),...expansionTabs,...(expansionTabs.length ? [divider()] : []),sort,expansionControl());
  tabs.scrollTop=tabsScroll;
  if (focused) [main,...expansionTabs].find(button=>button.dataset.warehouseTab===focused)?.focus({preventScroll:true});
  if (sortFocused) sort.focus({preventScroll:true});
}

function panel(area) {
  const block=element('section','inv-compartment');
  const storage=isStorageArea(area);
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
    tabs.setAttribute('aria-label','仓库切换与扩容管理');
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
  const title=element('h2','depot-detail-title',definition.name);
  title.title=definition.name;
  const type=element('span','depot-detail-type',itemKind(definition.type));
  heading.append(title);
  if (!TOUCH_DRAG_ENABLED) heading.append(type);
  head.append(heading);
  const close=element('button','depot-detail-close','×');
  close.type='button';
  close.setAttribute('aria-label','关闭物品介绍');
  close.addEventListener('click',()=>{ closeCard(); anchor.focus({preventScroll:true}); });
  head.append(close);
  const media=element('div','depot-detail-media');
  if (TOUCH_DRAG_ENABLED) media.append(type);
  if (definition.image) {
    const image=new Image();
    setGameImage(image, definition.image, 'item:' + definition.id);
    image.alt='';
    image.draggable=false;
    media.append(image);
  } else media.append(element('span','inv-symbol',itemKind(definition.type)));
  const meta=element('div','depot-detail-meta');
  if (definition.value>0) {
    const value=element('div','depot-detail-value');
    const coin=new Image();
    setGameImage(coin, 'icons/gold-icon.png');
    coin.alt=currencyName;
    coin.width=14;
    coin.height=14;
    coin.draggable=false;
    value.append(coin,element('span',null,formatCoins(definition.value)));
    meta.append(value);
  }
  if (definition.source?.weight!=null) {
    meta.append(element('div','depot-detail-weight',definition.source.weight+' kg'));
  }
  if (meta.childElementCount) media.append(meta);
  const body=element('div','depot-detail-body');
  body.append(element('p','depot-detail-description',itemDescription(definition)));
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
  screen.style.setProperty('--inv-item-inset',`calc(${itemGap/2} * var(--m-u, 1px))`);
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
  expansionManager?.update();
  if (Number.isSafeInteger(data.state.balance)) $('coins').textContent=formatCoins(data.state.balance);
  if (market && !raidMode) marketView.render();
}

async function act(action,success) {
  if (!data || pending) return;
  pending=true;
  const epoch=inventoryEpoch;
  const previous=data;
  const moving=action.kind==='move';
  const sorting=action.kind==='sortWarehouse';
  const market=!moving&&!sorting&&!['upgradeWarehouse','downgradeWarehouse','storeInWarehouse'].includes(action.kind);
  const preview=moving && action.area && data.state.items.find(item=>item.id===action.id);
  let previewItems;
  if (preview) {
    const {area,x,y,rotated}=action;
    const plan=gridMovePlan(data.state.items,defs,preview,{area,x,y,rotated},data.secureAllowed,{getGrid,warehouses:data.warehouses});
    previewItems=data.state.items.map(item=>plan?.has(item.id) ? {...item,at:plan.get(item.id)} : item);
    data={...data,state:{...data.state,items:previewItems}};
    render({market:false});
  }
  try{
    const response=await fetch(inventoryEndpoint(),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({...action,revision:previous.state.revision})});
    const result=await response.json();
    if(epoch!==inventoryEpoch)return;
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
      if (body) body.scrollTo(0,0);
    }
    if (success) message(typeof success==='function' ? success(result) : success);
    return result;
  } catch(error){
    if(epoch!==inventoryEpoch)return;
    if (preview && data.state.revision===previous.state.revision) {
      data=previous;
      render({market:false});
    }
    const failure=error.message||'操作未保存，请重试。';
    message(failure,{error:true});
    return {error:failure};
  }
  finally{if(epoch===inventoryEpoch)pending=false;}
}

function moveTo(item,target) {
  finishDrag();
  if (target.slot ? target.slot===item.at.slot
    : target.area===item.at.area && target.x===item.at.x && target.y===item.at.y && target.rotated===!!item.at.rotated) return;
  void act({kind:'move',id:item.id,...target},'');
}

document.addEventListener('keydown',event=>{
  if (event.repeat || event.ctrlKey || event.altKey || event.metaKey || $('inventory-screen').hidden
    || event.target.closest('input,textarea,select,[contenteditable],dialog[open]') || document.querySelector('dialog[open]')) return;
  const key=event.key.toLowerCase();
  if (dragging && key==='escape') finishDrag();
  else if (dragging && key==='r' && dragging.item.at.area) {
    event.preventDefault();
    dragging.rotated=!dragging.rotated;
    const state=dragging.touch;
    updateTouchTarget(state,state.lastX,state.lastY);
  } else if (!dragging && key==='f') {
    const hovered=$('inventory-screen').querySelector('[data-instance]:hover');
    const item=data?.state.items.find(entry=>entry.id===hovered?.dataset.instance);
    if (!item) return;
    event.preventDefault();
    quickUseItem(item);
  }
});
window.addEventListener('blur',finishDrag);

export async function resizeMainWarehouse(grow) {
  if (!await openInventory()) return;
  return act({kind:grow ? 'upgradeWarehouse' : 'downgradeWarehouse',area:mainWarehouse},
    grow ? '主仓库增加了 3 行。' : '主仓库减少了 3 行。');
}

export async function enterInventory(autoSort) {
  const loaded=await openInventory();
  if (loaded && autoSort && !$('inventory-screen').hidden) await act({kind:'sortWarehouse'});
}

export function openInventory() {
  const epoch=inventoryEpoch;
  if (loading) return loading;
  loading=(async()=>{
    try{
      const response=await fetch(inventoryEndpoint());
      if(!response.ok)throw new Error();
      const latest=await response.json();
      if(epoch!==inventoryEpoch)return;
      if (raidMode || !data || latest.state.revision>=data.state.revision) data=latest;
      render();
      message('');
      return true;
    }catch{message('仓库加载失败，切换界面后重试。');}
    finally{if(epoch===inventoryEpoch)loading=undefined;}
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
