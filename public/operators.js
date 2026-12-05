const $ = id => document.getElementById(id);
const list = $('roster-list');
const background = $('roster-background');
const DESIGN_WIDTH = 1600;
const DESIGN_HEIGHT = 900;
const MOBILE = document.documentElement.dataset.device === 'mobile';
// 手机端 4.5% 对应 84 × 44px。
const MOBILE_REFERENCE = { percent: 4.5, width: 84, height: 44 };
const MOBILE_GLOW = 30;
const MOBILE_TOP = 16 + MOBILE_GLOW;
const MOBILE_BOTTOM = 24;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const dock = {
  max: 1.2,
  widthPercent: MOBILE ? 6 : 15,
  heightPercent: MOBILE ? 6 : 15,
  frame: 0,
  items: [],
};
let roster = [];
let activeIndex = -1;
let pendingBackground;
let lastScroll = 0;
let smoothTarget;
let snapTimer;
let touching = false;
let wheelTarget;
let wheelFrame = 0;

function limitScroll(left) {
  return Math.max(0, Math.min(left, list.scrollWidth - list.clientWidth));
}

function cardCenter(index) {
  return dock.firstCenter + index * dock.pitch;
}

function retarget(center, index, immediate = false) {
  const radius = dock.pitch * 2.4;
  for (const [i, item] of dock.items.entries()) {
    const distance = Math.abs(center - cardCenter(i));
    const weight = distance < radius ? (1 + Math.cos(Math.PI * distance / radius)) / 2 : 0;
    item.target = i === index ? dock.max : 1 + (dock.max - 1) * weight;
  }
  if (immediate) {
    cancelAnimationFrame(dock.frame);
    dock.frame = 0;
    paint(1);
  } else if (!dock.frame) {
    dock.frame = requestAnimationFrame(tick);
  }
}

function paint(ease) {
  const span = Math.max(dock.max - 1, 0.0001);
  let moving = false;
  for (const item of dock.items) {
    const delta = item.target - item.scale;
    const next = Math.abs(delta) > 0.0006 ? item.scale + delta * ease : item.target;
    moving ||= next !== item.target;
    const strength = Math.max(0, Math.min(1, (next - 1) / span));
    if (next === item.scale && strength === item.strength) continue;
    item.scale = next;
    item.strength = strength;
    item.el.style.setProperty('--s', next.toFixed(4));
    item.el.style.setProperty('--k', strength.toFixed(4));
    item.el.style.zIndex = String(1 + Math.round(strength * 10));
  }
  return moving;
}

function tick() {
  dock.frame = paint(reduceMotion.matches ? 1 : .18) ? requestAnimationFrame(tick) : 0;
}

function stopWheel() {
  cancelAnimationFrame(wheelFrame);
  wheelFrame = 0;
  wheelTarget = undefined;
}

function alignActive(smooth = false) {
  clearTimeout(snapTimer);
  stopWheel();
  if (activeIndex < 0 || !list.clientWidth) return;
  const center = cardCenter(activeIndex);
  const left = limitScroll(center - list.clientWidth / 2);
  retarget(center, activeIndex, !smooth);
  if (!smooth || reduceMotion.matches || Math.abs(left - list.scrollLeft) < 1) {
    smoothTarget = undefined;
    list.scrollTo({left, behavior:'instant'});
    lastScroll = list.scrollLeft;
  } else {
    smoothTarget = left;
    list.scrollTo({left, behavior:'smooth'});
  }
}

function measure() {
  if (!dock.items.length) return;
  let width = DESIGN_WIDTH * dock.widthPercent / 100;
  let height = DESIGN_HEIGHT * dock.heightPercent / 100;
  if (MOBILE) {
    const viewportHeight = list.closest('.shell').clientHeight || innerHeight;
    const widthLimit = list.clientWidth ? (list.clientWidth - 2 * MOBILE_GLOW) / dock.max : Infinity;
    const heightLimit = (viewportHeight * .6 - MOBILE_TOP - MOBILE_BOTTOM) / dock.max;
    width = Math.min(MOBILE_REFERENCE.width * dock.widthPercent / MOBILE_REFERENCE.percent,
      Math.max(MOBILE_REFERENCE.width, widthLimit));
    height = Math.min(MOBILE_REFERENCE.height * dock.heightPercent / MOBILE_REFERENCE.percent,
      Math.max(MOBILE_REFERENCE.height, heightLimit));
  }
  const growth = width * (dock.max - 1);
  // 槽位保持等距，放大只改变绘制尺寸，滚动坐标不会被动画推移。
  const gap = (MOBILE ? 8 : 6) + growth * .85;
  const head = Math.ceil(height * (dock.max - 1) + (MOBILE ? MOBILE_TOP : 46));
  const bleed = Math.ceil(growth / 2) + (MOBILE ? MOBILE_GLOW : 8);
  list.style.setProperty('--dock-base', width.toFixed(2) + 'px');
  list.style.setProperty('--dock-h', height.toFixed(2) + 'px');
  list.style.setProperty('--dock-gap', gap.toFixed(2) + 'px');
  list.style.setProperty('--dock-head', head + 'px');
  list.style.setProperty('--dock-bleed', bleed + 'px');
  dock.pitch = width + gap;
  dock.firstCenter = dock.items[0].el.offsetLeft + width / 2;
  alignActive();
}

function scheduleSnap() {
  clearTimeout(snapTimer);
  if (touching || wheelFrame || smoothTarget !== undefined) return;
  snapTimer = setTimeout(() => {
    const left = list.scrollLeft;
    if (left > 1 && left < limitScroll(Infinity) - 1) alignActive(true);
  }, 150);
}

function updateFromScroll() {
  if (!list.clientWidth || !dock.items.length) return;
  const left = list.scrollLeft;
  if (left === lastScroll) return;
  lastScroll = left;
  if (smoothTarget !== undefined) {
    if (Math.abs(left - smoothTarget) < 1) smoothTarget = undefined;
    return;
  }
  const center = left + list.clientWidth / 2;
  const nearest = Math.round((center - dock.firstCenter) / dock.pitch);
  const index = Math.max(0, Math.min(roster.length - 1, nearest));
  show(index);
  retarget(center, index);
  scheduleSnap();
}

function moveWheel() {
  wheelFrame = 0;
  const distance = wheelTarget - list.scrollLeft;
  if (Math.abs(distance) < 1) {
    list.scrollLeft = wheelTarget;
    wheelTarget = undefined;
    scheduleSnap();
    return;
  }
  list.scrollLeft += Math.sign(distance) * Math.max(1, Math.abs(distance) * .26);
  wheelFrame = requestAnimationFrame(moveWheel);
}

function interruptAlignment() {
  clearTimeout(snapTimer);
  if (smoothTarget !== undefined) {
    smoothTarget = undefined;
    list.scrollTo({left:list.scrollLeft, behavior:'instant'});
  }
}

list.addEventListener('pointerdown', () => {
  interruptAlignment();
  stopWheel();
});
list.addEventListener('touchstart', () => { touching = true; }, {passive:true});
for (const type of ['touchend', 'touchcancel']) {
  list.addEventListener(type, () => {
    touching = false;
    scheduleSnap();
  }, {passive:true});
}
list.addEventListener('wheel', event => {
  if (event.ctrlKey || list.scrollWidth <= list.clientWidth || (!event.deltaX && !event.deltaY)) return;
  interruptAlignment();
  if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
    stopWheel();
    return;
  }
  event.preventDefault();
  const unit = event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? list.clientWidth : 1;
  const left = limitScroll((wheelTarget ?? list.scrollLeft) + event.deltaY * unit);
  if (reduceMotion.matches) list.scrollLeft = left;
  else {
    wheelTarget = left;
    if (!wheelFrame) wheelFrame = requestAnimationFrame(moveWheel);
  }
}, {passive:false});
list.addEventListener('scroll', updateFromScroll, {passive:true});
list.addEventListener('scrollend', () => { smoothTarget = undefined; });
list.addEventListener('focusin', event => {
  const index = dock.items.findIndex(item => item.el === event.target);
  if (index < 0 || !event.target.matches(':focus-visible')) return;
  show(index);
  alignActive();
});
addEventListener('resize', measure);

function show(index) {
  if (activeIndex === index) return;
  dock.items[activeIndex]?.el.setAttribute('aria-pressed','false');
  activeIndex = index;
  dock.items[index].el.setAttribute('aria-pressed','true');
  const operator = roster[index];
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
  activeIndex = -1;
  dock.items = [];
  list.replaceChildren();
  for (const [index, operator] of operators.entries()) {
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
    button.addEventListener('click',() => {
      show(index);
      alignActive(true);
    });
    dock.items.push({el:button,scale:1,target:1});
    list.append(button);
  }
  measure();
  resetOperator(selected);
}

export function resetOperator(selected) {
  touching = false;
  const index = Math.max(0, roster.findIndex(item => item.id === selected));
  if (roster.length) {
    show(index);
    alignActive();
  }
  document.querySelectorAll('.confirm-operator').forEach(button => { button.disabled = !roster.length; });
}

// 页面从隐藏切到显示后需要重新量宽度。
export function refreshDock() {
  measure();
}

export function setDockScale(value) {
  const next = Number(value);
  if (!Number.isFinite(next) || next < 1 || next > 2) return;
  dock.max = Math.round(next * 100) / 100;
  measure();
}

export function setDockSize(widthPercent, heightPercent) {
  const width = Number(widthPercent);
  const height = Number(heightPercent);
  if (Number.isFinite(width) && width >= 1 && width <= 30) dock.widthPercent = Math.round(width * 10) / 10;
  if (Number.isFinite(height) && height >= 1 && height <= 30) dock.heightPercent = Math.round(height * 10) / 10;
  measure();
}

export function selectedOperator() {
  return roster[activeIndex]?.id;
}
