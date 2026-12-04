const $ = id => document.getElementById(id);
const list = $('roster-list');
const background = $('roster-background');
const cards = new Map();
let active;
let pendingBackground;
let roster = [];

/* ---------- dock 缩放 ---------- */
/* 卡片尺寸由后台参数决定（占设计稿的百分比），固定不变，不随干员数量缩放 */
const DESIGN_WIDTH = 1600;
const DESIGN_HEIGHT = 900;
const MOBILE = document.documentElement.dataset.device === 'mobile';
// 手机端按原有的 4.5% 对应 84 × 44px 换算，默认设置可独立调整。
const MOBILE_CARD_REFERENCE = { percent: 4.5, width: 84, height: 44 };
const DEFAULT_CARD_PERCENT = MOBILE ? 6 : 15;
const MOBILE_GLOW_SPACE = 30;
const MOBILE_LIFT_SPACE = 16 + MOBILE_GLOW_SPACE;
const MOBILE_BOTTOM_SPACE = 24;
const DOCK = {
  gap: 6,
  radiusCards: 2.4,   // 影响半径（以卡片间距为单位）
  ease: 0.18,         // 每帧逼近目标的比例，越小越柔和
  max: 1.2,
  widthPercent: DEFAULT_CARD_PERCENT,
  heightPercent: DEFAULT_CARD_PERCENT,
  base: 0,
  height: 0,
  scale: 1,
  pointer: null,
  frame: 0,
  items: [],
  reduced: typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
};

function gameScale() {
  const value = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--game-scale'));
  return value > 0 ? value : 1;
}

// 按卡片静止位置算出每个槽位的中心，鼠标距离越近放大越多
function retarget() {
  const count = DOCK.items.length;
  if (!count) return;
  const pitch = DOCK.base + DOCK.gap;
  const radius = pitch * DOCK.radiusCards;
  const origin = DOCK.origin ?? 0;   // 第一张卡片左边缘在内容区里的位置
  const pointer = DOCK.pointer;
  for (let index = 0; index < count; index++) {
    let target = 1;
    if (pointer !== null) {
      const distance = Math.abs(pointer - (origin + index * pitch + DOCK.base / 2));
      if (distance < radius) target = 1 + (DOCK.max - 1) * (1 + Math.cos(Math.PI * distance / radius)) / 2;
    }
    DOCK.items[index].target = target;
  }
  // 鼠标所在（或最近）的那张卡片固定为最大倍数
  if (pointer !== null) {
    const nearest = Math.max(0, Math.min(count - 1, Math.round((pointer - origin - DOCK.base / 2) / pitch)));
    DOCK.items[nearest].target = DOCK.max;
  }
  if (!DOCK.frame) DOCK.frame = requestAnimationFrame(tick);
}

function tick() {
  DOCK.frame = 0;
  const ease = DOCK.reduced ? 1 : DOCK.ease;
  const span = Math.max(DOCK.max - 1, 0.0001);
  let moving = false;
  for (const item of DOCK.items) {
    const delta = item.target - item.scale;
    if (Math.abs(delta) > 0.0006) {
      item.scale += delta * ease;
      moving = true;
    } else {
      item.scale = item.target;
    }
    const k = Math.max(0, Math.min(1, (item.scale - 1) / span));
    if (k === item.k && item.scale === item.target && !item.dirty) continue;
    item.k = k;
    item.dirty = false;
    item.el.style.setProperty('--s', item.scale.toFixed(4));
    item.el.style.setProperty('--k', k.toFixed(4));
    item.el.style.zIndex = String(1 + Math.round(k * 10));
  }
  if (moving) DOCK.frame = requestAnimationFrame(tick);
}

// 鼠标停在任意一张卡片上时，整排卡片合计会变宽多少（以卡片宽度为单位）。
// 预先把这部分增量算进左右留白，悬停放大时不会突然冒出滚动条。
function growthFactor(count) {
  const radius = DOCK.radiusCards;
  let worst = 0;
  for (let pointer = 0; pointer < count; pointer++) {
    let sum = 0;
    for (let index = 0; index < count; index++) {
      const distance = Math.abs(index - pointer);
      if (distance < radius) sum += (DOCK.max - 1) * (1 + Math.cos(Math.PI * distance / radius)) / 2;
    }
    worst = Math.max(worst, sum);
  }
  return worst;
}

function measure() {
  const count = DOCK.items.length;
  if (!count) return;
  DOCK.scale = gameScale();
  DOCK.base = DESIGN_WIDTH * DOCK.widthPercent / 100;
  DOCK.height = DESIGN_HEIGHT * DOCK.heightPercent / 100;
  if (MOBILE) {
    const viewportHeight = list.closest('.shell').clientHeight || innerHeight;
    // 最大放大时一张卡片及其光影仍能完整显示，详情区至少留出约四成高度。
    const widthLimit = list.clientWidth ? (list.clientWidth - 2 * MOBILE_GLOW_SPACE) / DOCK.max : Infinity;
    const heightLimit = (viewportHeight * .6 - MOBILE_LIFT_SPACE - MOBILE_BOTTOM_SPACE) / DOCK.max;
    DOCK.base = Math.min(MOBILE_CARD_REFERENCE.width * DOCK.widthPercent / MOBILE_CARD_REFERENCE.percent,
      Math.max(MOBILE_CARD_REFERENCE.width, widthLimit));
    DOCK.height = Math.min(MOBILE_CARD_REFERENCE.height * DOCK.heightPercent / MOBILE_CARD_REFERENCE.percent,
      Math.max(MOBILE_CARD_REFERENCE.height, heightLimit));
  }
  DOCK.gap = MOBILE ? 8 : 6;
  // 顶部留白要容纳放大上浮，左右留白容纳放大推开
  const head = Math.ceil(DOCK.height * (DOCK.max - 1) + (MOBILE ? MOBILE_LIFT_SPACE : 46));
  // 首尾卡片放大时会向左右溢出，滚动容器两侧留出与卡片宽度匹配的空间，避免被裁切
  const bleed = Math.ceil(DOCK.base * (DOCK.max - 1) / 2) + (MOBILE ? MOBILE_GLOW_SPACE : 6);
  const padX = MOBILE ? bleed : Math.ceil(DOCK.base * growthFactor(count) / 2) + 12;
  // 排得下时整排居中，排不下时从左留白处开始（safe center 的行为）
  const contentWidth = count * DOCK.base + (count - 1) * DOCK.gap;
  const free = list.clientWidth - padX * 2 - contentWidth;
  DOCK.origin = padX + Math.max(0, free / 2);
  list.style.setProperty('--dock-base', DOCK.base.toFixed(2) + 'px');
  list.style.setProperty('--dock-h', DOCK.height.toFixed(2) + 'px');
  list.style.setProperty('--dock-gap', DOCK.gap + 'px');
  list.style.setProperty('--dock-head', head + 'px');
  list.style.setProperty('--dock-bleed', bleed + 'px');
  if (MOBILE && DOCK.pointerClient === undefined && active) {
    pointToActive();
    return;
  }
  if (MOBILE && DOCK.pointerClient !== undefined) DOCK.pointer = pointerFrom(DOCK.pointerClient);
  retarget();
}

function pointToCard(index) {
  DOCK.pointer = DOCK.origin + index * (DOCK.base + DOCK.gap) + DOCK.base / 2;
  DOCK.pointerClient = undefined;
  retarget();
}

function pointToActive() {
  if (!MOBILE) return;
  const index = roster.findIndex(item => item.id === active?.id);
  if (index >= 0) pointToCard(index);
}

// 把鼠标屏幕坐标换算成「卡片栏内容区」里的横向位置
function pointerFrom(clientX) {
  const rect = list.getBoundingClientRect();
  DOCK.scale = gameScale();
  return (clientX - rect.left) / DOCK.scale + list.scrollLeft;
}

list.addEventListener('pointerdown', event => {
  if (event.pointerType === 'mouse') return;
  DOCK.touchMode = true;
  DOCK.touchActive = true;
  DOCK.pointerClient = event.clientX;
  DOCK.pointer = pointerFrom(event.clientX);
  retarget();
});
list.addEventListener('pointerup', event => {
  if (event.pointerType !== 'touch') return;
  DOCK.touchActive = false;
  // 抬起后焦点回到当前选中的干员；点选时 click 会再把它指向新卡片
  setTimeout(pointToActive, 0);
});
list.addEventListener('pointercancel', event => {
  if (event.pointerType !== 'touch') return;
  DOCK.touchActive = false;
  setTimeout(pointToActive, 0);
});
list.addEventListener('pointermove', event => {
  DOCK.pointerClient = event.clientX;
  DOCK.pointer = pointerFrom(event.clientX);
  retarget();
});
list.addEventListener('pointerleave', event => {
  // 触摸抬起后保留放大，方便 iOS 上看到与桌面悬停一致的效果
  if (event.pointerType === 'touch') return;
  DOCK.pointerClient = undefined;
  DOCK.pointer = null;
  retarget();
});
// 键盘操作：聚焦的卡片按鼠标悬停处理
list.addEventListener('focusin', event => {
  const index = DOCK.items.findIndex(item => item.el === event.target.closest('.roster-option'));
  if (index < 0) return;
  pointToCard(index);
});
list.addEventListener('focusout', event => {
  if (event.relatedTarget && list.contains(event.relatedTarget)) return;
  DOCK.pointerClient = undefined;
  DOCK.pointer = null;
  retarget();
});
// 鼠标滚轮横向滚动：竖直滚轮在卡片栏上直接转为横向
list.addEventListener('wheel', event => {
  if (event.ctrlKey) return;                       // 留给浏览器缩放
  if (list.scrollWidth <= list.clientWidth) return; // 排得下就不拦截
  const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
  if (!delta) return;
  event.preventDefault();
  const step = event.deltaMode === 1 ? delta * 40 : event.deltaMode === 2 ? delta * list.clientWidth : delta;
  list.scrollLeft += step;
}, {passive:false});
// 滚动时鼠标屏幕位置没变，但相对卡片的位置变了，需要重算放大目标
list.addEventListener('scroll', () => {
  if (DOCK.touchMode && !DOCK.touchActive) {
    pointToActive();
    return;
  }
  if (DOCK.pointerClient === undefined) return;
  DOCK.pointer = pointerFrom(DOCK.pointerClient);
  retarget();
}, {passive:true});
addEventListener('resize', measure);

/* ---------- 干员展示 ---------- */
function show(operator) {
  cards.get(active?.id)?.setAttribute('aria-pressed','false');
  active = operator;
  cards.get(operator.id).setAttribute('aria-pressed','true');
  pointToActive();
  $('roster-name').textContent = operator.name;
  $('roster-identity').textContent = operator.fullName+' · '+operator.shortName;
  $('roster-role').textContent = operator.role;
  $('roster-bio').textContent = operator.bio;
  if (pendingBackground === operator.background) return;
  pendingBackground = operator.background;
  const preload = new Image();
  preload.src = operator.background;
  preload.decode().then(() => {
    if (pendingBackground === operator.background) background.src = preload.src;
  }).catch(() => {
    if (pendingBackground === operator.background) pendingBackground = undefined;
  });
}

export function prepareOperators(operators, selected) {
  roster = operators;
  cards.clear();
  DOCK.items = [];
  list.replaceChildren();
  for (const operator of operators) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'roster-option';
    button.setAttribute('aria-pressed','false');
    button.setAttribute('aria-label',operator.name+' · '+operator.role);
    const card = document.createElement('span');
    card.className = 'roster-card';
    const avatar = new Image();
    avatar.loading = 'lazy';
    avatar.decoding = 'async';
    avatar.src = operator.avatar;
    avatar.alt = '';
    card.append(avatar);
    button.append(card);
    button.addEventListener('click',() => show(operator));
    cards.set(operator.id,button);
    DOCK.items.push({el:button,id:operator.id,scale:1,target:1,k:0,dirty:true});
    list.append(button);
  }
  measure();
  resetOperator(selected);
}

export function resetOperator(selected) {
  const operator = roster.find(item => item.id === selected) ?? roster[0];
  if (operator) show(operator);
  document.querySelectorAll('.confirm-operator').forEach(button => { button.disabled = !operator; });
}

// 页面从隐藏切到显示后需要重新量宽度
export function refreshDock() {
  measure();
}

export function setDockScale(value) {
  const next = Number(value);
  if (!Number.isFinite(next) || next < 1 || next > 2) return;
  DOCK.max = Math.round(next * 100) / 100;
  measure();
}

// 卡片宽高：占屏幕宽/高的百分比（1–30）
export function setDockSize(widthPercent, heightPercent) {
  const width = Number(widthPercent);
  const height = Number(heightPercent);
  if (Number.isFinite(width) && width >= 1 && width <= 30) DOCK.widthPercent = Math.round(width * 10) / 10;
  if (Number.isFinite(height) && height >= 1 && height <= 30) DOCK.heightPercent = Math.round(height * 10) / 10;
  measure();
}

export function selectedOperator() {
  return active?.id;
}
