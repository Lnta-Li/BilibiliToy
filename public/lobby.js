import {startRaid,resumeRaid} from './raid.js';
import { prepareOperators, refreshDock, resetOperator, selectedOperator, setDockScale, setDockSize } from './operators.js';
import { closeMarket, currentBalance, enterInventory, openInventory, openMarket, resizeMainWarehouse } from './inventory.js';
import { currencyName, formatCoins, defaultSecureAutoValue, hasValidSecureValue, warehouseSortGroups, warehouseSortSettings, applyQuality, qualityOf } from './inventory-model.js';
import { showToast as notify } from './toast.js';
import { closeItemMenu } from './item-menu.js';
import { openMailbox, startActivity } from './mail.js';
import { showBan, showGuestNotice, signOut } from './account.js';
import {gameImage, setGameImage} from './game-assets.js';
import {finishGameLoading, lobbyResources} from './game-loading.js';

const $ = id => document.getElementById(id);
const panel = $('panel');
const content = $('panel-content');
const backdrop = document.querySelector('.backdrop');
const shell = document.querySelector('.shell');
const titles = { profile:'个人中心', maps:'战略板', storage:'仓库', operators:'特战干员', division:'部门', market:'交易行', workbench:'改枪台', mail:'邮件', settings:'玩家设置', loadout:'配装', depart:'出发准备' };
let model;
let pending = false;
let screen;
let rosterSnapshot;
let toyProfile;
const screens = new Set(['profile','storage','division','market','workbench','mail','settings']);
// 战略板点位坐标（画布百分比，以图标中心为锚点）。
// 布局参考战略板原图：零号大坝居中偏上，长弓溪谷在左上，巴克什与潮汐监狱在左下，
// AZ3 与航天基地在右侧。
// 约束：左侧战区列表占 x < 20%，底部详情横条占 y > 72%，点位整体避开这两块。
const PIN_LAYOUT = {
  inlet:  { x: 42, y: 26 },
  valley: { x: 27, y: 45 },
  ridge:  { x: 35, y: 60 },
  prison: { x: 51, y: 67 },
  az3:    { x: 69, y: 55 },
  works:  { x: 84, y: 62 }
};
const PIN_LAYOUT_MOBILE = {
  inlet:  { x: 41.2, y: 31.1 },
  valley: { x: 17.0, y: 41.6 },
  ridge:  { x: 31.7, y: 56.4 },
  prison: { x: 48.8, y: 63.1 },
  az3:    { x: 65.5, y: 52.5 },
  works:  { x: 80.9, y: 43.8 }
};
function pinPosition(id) {
  const table = MOBILE ? PIN_LAYOUT_MOBILE : PIN_LAYOUT;
  return table[id] ?? { x: 50, y: 50 };
}
// 战略板当前预览的战区（未部署前不写服务器）
let previewMap;

const DESIGN_WIDTH = 1600;
const DESIGN_HEIGHT = 900;
const MOBILE = document.documentElement.dataset.device === 'mobile';
const ui = {
  scale: 100,
  emptyCell: {background:'rgba(128,128,128,0.5)', borderColor:'rgba(255,255,255,0.5)', borderWidth:1}
};

function applyScale() {
  // 手机端不缩放设计稿：直接按 1:1 CSS 像素排版，由 mobile.css 重排
  const scale = MOBILE ? 1 : Math.min(innerWidth / DESIGN_WIDTH, innerHeight / DESIGN_HEIGHT) * (ui.scale / 100);
  if (!(scale > 0)) return;
  if (!MOBILE) shell.style.height = (innerHeight / scale) + 'px';
  const root = document.documentElement.style;
  root.setProperty('--game-scale', String(scale));
  root.setProperty('--hairline', (1 / scale) + 'px');
  root.setProperty('--inv-cell-bg', ui.emptyCell.background);
  root.setProperty('--inv-cell-border-color', ui.emptyCell.borderColor);
  root.setProperty('--inv-cell-border-width', (ui.emptyCell.borderWidth / scale) + 'px');
}

async function setBackground(appearance) {
  if (!appearance?.lobbyBackground) return;
  const source = await gameImage(appearance.lobbyBackground, 'lobbyBackground');
  backdrop.style.setProperty('--lobby-background', 'url(' + JSON.stringify(source) + ')');
}

function applyAppearance(appearance) {
  if (!appearance) return;
  void setBackground(appearance).catch(() => {});
  if (appearance.ui?.emptyCell) {
    ui.scale = appearance.ui.scale;
    Object.assign(ui.emptyCell, appearance.ui.emptyCell);
    applyScale();
  }
  setDockScale(appearance.ui?.rosterDockScale ?? 1.2);
  const cardWidth = MOBILE ? appearance.ui?.rosterMobileCardWidth ?? 6 : appearance.ui?.rosterCardWidth ?? 15;
  const cardHeight = MOBILE ? appearance.ui?.rosterMobileCardHeight ?? 6 : appearance.ui?.rosterCardHeight ?? 15;
  setDockSize(cardWidth, cardHeight);
}

if (typeof BroadcastChannel === 'function') {
  const updates = new BroadcastChannel('toy-appearance');
  updates.addEventListener('message', event => applyAppearance(event.data));
}

addEventListener('resize', applyScale);
applyScale();


function node(tag, className, text) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (text != null) item.textContent = text;
  return item;
}

// 本地头像走资源映射（Toy 包内是哈希文件名），外部头像直接用源地址。
function showAvatar(image, url) {
  if (!url) {
    setGameImage(image, 'media/default-avatar.svg');
    return;
  }
  if (/^(?:\/)?media\//.test(url)) {
    setGameImage(image, url);
    return;
  }
  image.referrerPolicy = 'no-referrer';
  image.src = url;
  image.addEventListener('error', () => setGameImage(image, 'media/default-avatar.svg'), {once:true});
}

function textRow(text, target = content) {
  const p = document.createElement('p');
  p.textContent = text;
  target.append(p);
}

function choices(items, selected, field, describe) {
  for (const item of items) {
    const button = document.createElement('button');
    button.className = 'choice';
    button.type = 'button';
    button.setAttribute('aria-pressed', String(item.id === selected));
    const name = document.createElement('strong');
    name.textContent = item.name;
    const details = document.createElement('small');
    details.textContent = describe(item);
    if (item.image) {
      const preview = document.createElement('img');
      setGameImage(preview, item.image, 'item:' + item.id);
      preview.alt = '';
      preview.loading = 'lazy';
      const summary = document.createElement('span');
      summary.append(name, details);
      button.classList.add('choice--map');
      button.append(preview, summary);
    } else {
      button.append(name, details);
    }
    button.addEventListener('click', async () => {
      if (await update({[field]: item.id})) panel.close();
    });
    content.append(button);
  }
}

function renderAccount() {
  const username=$('username');
  const profile=username.closest('button');
  username.textContent=toyProfile?.nickname || model.catalog.profile.name;
  const avatar=profile.querySelector('img');
  const avatarUrl=toyProfile?.avatar || model.account?.avatar;
  if (avatar.dataset.requested!==avatarUrl) {
    avatar.dataset.requested=avatarUrl ?? '';
    showAvatar(avatar, avatarUrl);
  }
  profile.setAttribute('aria-label',model.account?.kind==='registered' ? '打开个人中心' : '查看游客账号');
}

function render() {
  const {catalog, state} = model;
  const snapshot = JSON.stringify(catalog.operators);
  if (snapshot !== rosterSnapshot) {
    prepareOperators(catalog.operators,state.operator);
    rosterSnapshot = snapshot;
  }
  const map = catalog.maps.find(item => item.id === state.map);
  $('map-name').textContent = map.name;
  $('map-region').textContent = map.region ?? '';
  $('mode').textContent = map.mode;
  $('risk').textContent = map.risk;
  const operator = catalog.operators.find(item => item.id === state.operator);
  $('operator').textContent = operator.name;
  $('operator-role').textContent = operator.role ?? '';
  setGameImage($('operator-avatar'), operator.avatar, 'operator:avatar:' + operator.id, 'media/default-avatar.svg');
  renderAccount();
  $('coins').textContent = formatCoins(currentBalance() ?? catalog.profile.coins);
  $('squad').checked = state.squad;
  setGameImage($('map-image'), map.image, undefined, 'media/outpost.jpg');
  applyAppearance(model.appearance);
  if (screen==='storage') void openInventory();
  else if (screen==='market') void openMarket();
  else if (screen==='strategy') renderStrategy();
  else if (screens.has(screen)) renderScreenContent(screen);
}

async function update(patch) {
  if (pending || !model) return false;
  pending = true;
  try {
    const response = await fetch('api/lobby', {method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify(patch)});
    if (!response.ok) throw new Error('保存失败');
    model = await response.json();
    render();
    return true;
  } catch {
    notify('大厅设置未保存，请重试');
    return false;
  } finally { pending = false; }
}

/* ---------- 战略板（地图选择） ---------- */

function pinImage(id) {
  return 'media/strategy/pins/' + id + '.png';
}

function renderStrategy() {
  const {catalog, state} = model;
  const maps = catalog.maps;
  if (!maps.some(item => item.id === previewMap)) previewMap = state.map;

  const pins = $('strategy-pins');
  const list = $('strategy-list');
  pins.replaceChildren();
  list.replaceChildren();

  maps.forEach((map, index) => {
    const position = pinPosition(map.id);

    // 沙盘点位
    const pin = node('button','strategy-pin');
    pin.type = 'button';
    pin.setAttribute('role','radio');
    pin.setAttribute('aria-checked',String(map.id === previewMap));
    pin.setAttribute('aria-label',map.name);
    pin.style.setProperty('--pin-x',position.x + '%');
    pin.style.setProperty('--pin-y',position.y + '%');
    pin.style.setProperty('--pin-order',String(index));
    const art = node('span','strategy-pin-art');
    const image = document.createElement('img');
    setGameImage(image, pinImage(map.id));
    image.alt = '';
    image.loading = 'lazy';
    image.draggable = false;
    // 图标缺失时退回文字标记，不留破图
    image.addEventListener('error',() => { art.classList.add('is-fallback'); image.remove(); });
    art.append(image);
    pin.append(node('span','strategy-pin-label',map.name),art);
    pin.addEventListener('click',() => selectMap(map.id));
    pins.append(pin);

    // 左侧战区列表
    const item = node('button','strategy-item');
    item.type = 'button';
    item.setAttribute('role','radio');
    item.setAttribute('aria-checked',String(map.id === previewMap));
    const thumb = document.createElement('img');
    setGameImage(thumb, pinImage(map.id));
    thumb.alt = '';
    thumb.loading = 'lazy';
    thumb.draggable = false;
    thumb.addEventListener('error',() => thumb.remove());
    const copy = node('span');
    copy.append(node('strong',null,map.name),node('small',null,map.region ?? map.mode));
    item.append(thumb,copy);
    item.addEventListener('click',() => selectMap(map.id));
    list.append(item);
  });

  renderStrategyDetail();
}

function renderStrategyDetail() {
  const {catalog, state} = model;
  const map = catalog.maps.find(item => item.id === previewMap) ?? catalog.maps[0];
  const detail = $('strategy-detail');
  const tags = node('div','strategy-detail-tags');
  tags.append(node('span','strategy-tag',map.mode),node('span','strategy-tag strategy-tag--risk',map.risk));
  // 底部横条：左栏放标签/名称/区域，右栏放正文
  // 标签与地图名同行（名称在左、标签紧随其后），省掉一行高度
  const title = node('div','strategy-detail-title');
  title.append(node('h3',null,map.name), tags);
  const head = node('div','strategy-detail-head');
  head.append(title, node('p','strategy-detail-region',map.region ?? ''));
  detail.replaceChildren(head, node('p','strategy-detail-body',map.description ?? ''));
  // 内容换入动画
  detail.classList.remove('is-switching');
  void detail.offsetWidth;
  detail.classList.add('is-switching');
  const confirm = $('strategy-confirm');
  const current = map.id === state.map;
  confirm.disabled = current;
  confirm.textContent = current ? '当前战区' : '部署';
}

function selectMap(id) {
  if (previewMap === id) return;
  previewMap = id;
  // 点位与列表按下标一一对应，同步选中态
  const index = model.catalog.maps.findIndex(item => item.id === id);
  for (const [i, pin] of [...$('strategy-pins').children].entries()) {
    pin.setAttribute('aria-checked',String(i === index));
  }
  for (const [i, item] of [...$('strategy-list').children].entries()) {
    item.setAttribute('aria-checked',String(i === index));
  }
  renderStrategyDetail();
}

function renderScreenContent(next) {
  const target = $('screen-content');
  $('screen-title').textContent = titles[next];
  target.replaceChildren();
  if (!model) {
    textRow('大厅数据尚未载入。',target);
    return;
  }
  switch(next) {
    case 'profile':
      renderProfile(target);
      break;
    case 'mail':
      openMailbox(target);
      break;
    case 'settings':
      renderPlayerSettings(target);
      break;
    default:
      textRow(titles[next]+'将在后续版本开放。',target);
  }
}

/* 个人中心：账户身份与退出登录的唯一入口 */
function renderProfile(target) {
  const account = model.account ?? {};
  const page = node('div','settings-layout settings-layout--single');
  const main = node('div','settings-main');
  const card = node('article','settings-card');
  const body = node('div','settings-card-body');

  const head = node('div','profile-account');
  const avatar = document.createElement('img');
  avatar.width = 56;
  avatar.height = 56;
  avatar.alt = '';
  const avatarUrl = toyProfile?.avatar || account.avatar;
  showAvatar(avatar, avatarUrl);
  head.append(avatar,node('strong',null,toyProfile?.nickname || model.catalog.profile.name));

  const facts = node('dl','settings-facts');
  const fact = (term,value) => {
    const item = node('div','settings-fact');
    item.append(node('dt',null,term),node('dd',null,value));
    facts.append(item);
  };
  fact('登录方式',account.channel==='toy' ? '哔哩哔哩账号' : '官网账户');
  fact('账户类型',account.kind==='registered' ? '正式账户' : '游客账户');
  body.append(head,facts);
  card.append(body);
  main.append(card);

  if (account.channel==='website'&&account.kind==='registered') {
    const foot = node('footer','settings-foot');
    const logout = node('button','settings-danger','退出登录');
    logout.type = 'button';
    logout.addEventListener('click',async()=>{
      logout.disabled = true;
      try {await signOut();}
      catch (error) {notify(error.message,{error:true});logout.disabled=false;}
    });
    foot.append(logout);
    main.append(foot);
  }

  page.append(main);
  target.append(page);
}

function settingsRowCopy(title, description, control, id) {
  const copy=node('div','settings-row-copy');
  const heading=node(control ? 'label' : 'div','settings-row-title',title);
  if (control) heading.htmlFor=control.id;
  const hint=node('p',null,description);
  hint.id=`${control?.id ?? id}-hint`;
  control?.setAttribute('aria-describedby',hint.id);
  copy.append(heading,hint);
  return copy;
}

function warehouseSortFields(body) {
  const saved=warehouseSortSettings(model.state.warehouseSort);
  function selectField(title,description,id,options,value) {
    const row=node('div','settings-row settings-sort-row');
    const select=node('select','settings-sort-select');
    select.id=id;
    for (const [key,title] of options) {
      const option=node('option',null,title);
      option.value=key;
      select.append(option);
    }
    select.value=value;
    row.append(settingsRowCopy(title,description,select),select);
    body.append(row);
    return {select,row};
  }
  const modeField=selectField('仓库自动整理方式','选择整理时按物品价值排列，或按物品类型分组。','warehouse-sort-mode',
    [['value','按价值排序'],['type','按类型排序']],saved.mode);
  const mode=modeField.select;
  const direction=selectField('价值顺序','选择按价值整理时，优先排列高价值或低价值物品。','warehouse-sort-direction',
    [['desc','从高到低'],['asc','从低到高']],saved.direction);
  const list=node('ol','settings-sort-order');
  const typeOrder=node('div','settings-row settings-sort-row settings-sort-type-row');
  typeOrder.append(settingsRowCopy('物品类型顺序','拖动右侧手柄调整类型的排列顺序。',null,'warehouse-sort-types'),list);
  list.setAttribute('aria-label','物品类型排序顺序');
  list.setAttribute('aria-describedby','warehouse-sort-types-hint');
  const order=()=>Array.from(list.children,row=>row.dataset.type);
  function move(row,target,before) {
    const siblings=Array.from(list.children).filter(entry=>entry!==row);
    const positions=siblings.map(entry=>entry.offsetTop +
      (getComputedStyle(entry).transform==='none' ? 0 : new DOMMatrixReadOnly(getComputedStyle(entry).transform).m42));
    list.insertBefore(row,before ? target : target.nextElementSibling);
    siblings.forEach((entry,index)=>{
      const delta=positions[index]-entry.offsetTop;
      entry.getAnimations().forEach(animation=>animation.cancel());
      if (delta && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        entry.animate([{transform:'translateY('+delta+'px)'},{transform:'translateY(0)'}],
          {duration:180,easing:'cubic-bezier(.2,.75,.25,1)'});
      }
    });
  }
  for (const type of saved.order) {
    const row=node('li','settings-sort-item');
    row.dataset.type=type;
    const handle=node('button','settings-sort-handle','⠿');
    handle.type='button';
    handle.setAttribute('aria-label','调整'+warehouseSortGroups[type]+'顺序');
    row.append(node('span',null,warehouseSortGroups[type]),handle);
    list.append(row);
    handle.addEventListener('keydown',event=>{
      if (!['ArrowUp','ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const up=event.key==='ArrowUp';
      const target=up ? row.previousElementSibling : row.nextElementSibling;
      if (target) {
        move(row,target,up);
        handle.focus({preventScroll:true});
      }
    });
    row.addEventListener('pointerdown',event=>{
      if (event.button!==0 || !event.isPrimary) return;
      if (event.pointerType==='touch' && !handle.contains(event.target)) return;
      const scroller=MOBILE ? list.closest('.settings-pane') : list;
      const initial=row.getBoundingClientRect();
      const offset=event.clientY-initial.top;
      const originalNext=row.nextElementSibling;
      let ghost;
      let frame=0;
      let pointerY=event.clientY;
      function reorder() {
        const bounds=list.getBoundingClientRect();
        const center=pointerY-offset+initial.height/2;
        const scale=bounds.height/list.offsetHeight;
        const siblings=Array.from(list.children).filter(entry=>entry!==row);
        const after=siblings.find(entry=>center<bounds.top+(entry.offsetTop-list.scrollTop+entry.offsetHeight/2)*scale);
        if (after!==row.nextElementSibling && (after || row.nextElementSibling)) move(row,after ?? siblings.at(-1),!!after);
      }
      function scrollList() {
        const bounds=scroller.getBoundingClientRect();
        const speed=pointerY<bounds.top+28 ? -6 : pointerY>bounds.bottom-28 ? 6 : 0;
        if (speed) {
          const previous=scroller.scrollTop;
          scroller.scrollTop+=speed;
          if (previous!==scroller.scrollTop) reorder();
        }
        frame=requestAnimationFrame(scrollList);
      }
      const onMove=moveEvent=>{
        if (moveEvent.pointerId!==event.pointerId) return;
        pointerY=moveEvent.clientY;
        if (!ghost) {
          if (Math.abs(pointerY-event.clientY)<4) return;
          ghost=row.cloneNode(true);
          ghost.classList.add('settings-sort-ghost');
          ghost.setAttribute('aria-hidden','true');
          ghost.inert=true;
          // 设置界面整体带缩放，幽灵挂在 body 上需按同一比例缩放，尺寸与文字才会与正常条目一致。
          const scale=row.offsetHeight ? initial.height/row.offsetHeight : 1;
          ghost.style.width=initial.width/scale+'px';
          ghost.style.height=initial.height/scale+'px';
          ghost.style.transformOrigin='top left';
          ghost.style.transform='scale('+scale+')';
          ghost.style.left=initial.left+'px';
          const rowStyle=getComputedStyle(row);
          ghost.style.fontFamily=rowStyle.fontFamily;
          ghost.style.fontSize=rowStyle.fontSize;
          ghost.style.fontWeight=rowStyle.fontWeight;
          ghost.style.fontStyle=rowStyle.fontStyle;
          ghost.style.lineHeight=rowStyle.lineHeight;
          ghost.style.letterSpacing=rowStyle.letterSpacing;
          document.body.append(ghost);
          row.classList.add('is-lifted');
          frame=requestAnimationFrame(scrollList);
        }
        ghost.style.top=(pointerY-offset)+'px';
        reorder();
      };
      const end=endEvent=>{
        if (endEvent.type!=='blur' && endEvent.pointerId!==event.pointerId) return;
        cancelAnimationFrame(frame);
        window.removeEventListener('pointermove',onMove);
        window.removeEventListener('pointerup',end);
        window.removeEventListener('pointercancel',end);
        window.removeEventListener('blur',end);
        if (endEvent.type!=='pointerup' && ghost) list.insertBefore(row,originalNext);
        row.classList.remove('is-lifted');
        ghost?.remove();
      };
      window.addEventListener('pointermove',onMove);
      window.addEventListener('pointerup',end);
      window.addEventListener('pointercancel',end);
      window.addEventListener('blur',end);
    });
  }
  function syncMode() {
    direction.row.hidden=mode.value!=='value';
    typeOrder.hidden=mode.value!=='type';
  }
  mode.addEventListener('change',syncMode);
  body.append(typeOrder);
  syncMode();
  const autoRow=node('div','settings-row settings-sort-row');
  const toggle=node('label','squad-toggle');
  const auto=node('input');
  auto.id='warehouse-sort-auto';
  auto.type='checkbox';
  auto.checked=saved.auto;
  const box=node('span','squad-box');
  box.setAttribute('aria-hidden','true');
  toggle.append(auto,box);
  autoRow.append(settingsRowCopy('每次进入仓库执行自动整理','开启后，每次打开仓库都会按上面的方式整理物品。',auto),toggle);
  body.insertBefore(autoRow,modeField.row);
  return ()=>({mode:mode.value,direction:direction.select.value,order:order(),auto:auto.checked});
}

function renderPlayerSettings(target) {
  const page = node('div','settings-layout');
  const side = node('aside','settings-nav');
  side.append(node('p','settings-nav-title','PLAYER'));
  const tabs = node('nav','settings-tabs');
  tabs.setAttribute('role','tablist');
  tabs.setAttribute('aria-label','设置分类');
  side.append(tabs);

  const main = node('div','settings-main');

  /* 玩法 */
  const play = node('section','settings-pane');
  play.id = 'settings-pane-play';
  play.dataset.settingsPane = 'play';
  play.setAttribute('role','tabpanel');
  play.setAttribute('aria-labelledby','settings-tab-play');

  const form = node('form','settings-card');
  form.id = 'player-settings-form';
  const playBody = node('div','settings-card-body');
  const row = node('div','settings-row');
  const field = node('div','settings-field');
  const input = node('input');
  input.id = 'secure-auto-value';
  input.type = 'number';
  input.min = '0';
  input.max = '1000000000';
  input.step = '1';
  input.required = true;
  input.value = model.state.secureAutoValue ?? defaultSecureAutoValue;
  field.append(input,node('span',null,currencyName));
  row.append(settingsRowCopy('自动放入安全箱价值','超过此估值的物品，在从右侧容器转入时优先进入安全箱。',input),field);
  playBody.append(row);
  const warehouseSort=warehouseSortFields(playBody);

  form.append(playBody);

  // 保存按钮由布局单独定位，通过 form 属性关联原生校验与提交。
  const foot = node('footer','settings-foot');
  const save = node('button','settings-save primary','保存设置');
  save.type = 'submit';
  save.setAttribute('form',form.id);
  foot.append(save);
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if (!hasValidSecureValue(input.valueAsNumber)) return;
    save.disabled = true;
    if (await update({secureAutoValue:input.valueAsNumber,warehouseSort:warehouseSort()})) notify('玩家设置已保存。');
    if (save.isConnected) save.disabled = false;
  });
  play.append(form);

  const debug=node('section','settings-pane');
  debug.id='settings-pane-debug';
  debug.setAttribute('role','tabpanel');
  debug.setAttribute('aria-labelledby','settings-tab-debug');
  const debugCard=node('div','settings-card settings-card-body settings-debug-card');
  const resizeButtons=[];
  for (const [grow,title] of [[true,'升级主仓库'],[false,'降级主仓库']]) {
    const row=node('div','settings-row');
    const button=node('button','settings-save primary',grow ? '升级' : '降级');
    const id=grow ? 'settings-warehouse-grow' : 'settings-warehouse-shrink';
    button.type='button';
    button.setAttribute('aria-label',title);
    button.setAttribute('aria-describedby',`${id}-hint`);
    resizeButtons.push(button);
    row.append(settingsRowCopy(title,grow ? '为主仓库增加 3 行储物格。' : '将主仓库容量减少 3 行储物格。',null,id),button);
    debugCard.append(row);
    button.addEventListener('click',async()=>{
      resizeButtons.forEach(control=>{control.disabled=true;});
      try { await resizeMainWarehouse(grow); }
      finally { resizeButtons.forEach(control=>{control.disabled=false;}); }
    });
  }
  debug.append(debugCard);

  const buttons = [];
  for (const [id,title] of [['play','玩法'],['debug','Debug']]) {
    const button = node('button','settings-tab');
    button.type = 'button';
    button.id = 'settings-tab-'+id;
    button.dataset.settingsTab = id;
    button.setAttribute('role','tab');
    button.setAttribute('aria-controls','settings-pane-'+id);
    button.append(node('span',null,title));
    button.addEventListener('click',()=>select(id));
    tabs.append(button);
    buttons.push(button);
  }

  function select(id) {
    for (const button of buttons) button.setAttribute('aria-selected',String(button.dataset.settingsTab===id));
    play.hidden = id!=='play';
    debug.hidden = id!=='debug';
    foot.hidden = id!=='play';
  }

  main.append(play,debug,foot);
  page.append(side,main);
  target.append(page);
  select('play');
}

function showScreen(next) {
  if (screen === next) return;
  if (panel.open) panel.close();
  closeItemMenu();
  screen = next;
  $('lobby-screen').hidden = next !== 'lobby';
  $('operators-screen').hidden = next !== 'operators';
  $('roster-scene').hidden = next !== 'operators';
  $('strategy-screen').hidden = next !== 'strategy';
  $('strategy-scene').hidden = next !== 'strategy';
  $('strategy-overlay').hidden = next !== 'strategy';
  $('inventory-screen').hidden = next !== 'storage';
  $('market-screen').hidden = next !== 'market';
  if (next!=='market') closeMarket();
  $('other-screen').hidden = !screens.has(next) || next==='storage' || next==='market';
  $('other-screen').classList.toggle('panel-screen',next==='settings'||next==='profile');
  $('other-screen').classList.toggle('mail-screen',next==='mail');
  const nav = document.querySelector('.mast nav');
  nav.querySelector('[aria-current]')?.removeAttribute('aria-current');
  nav.querySelector('[data-screen="'+next+'"]')?.setAttribute('aria-current','page');
  shell.dataset.view = next;
  const heading = $('screen-heading');
  if (heading) heading.textContent = titles[next] ?? '游戏大厅';
  if (next === 'operators' && model) {
    resetOperator(model.state.operator);
    refreshDock();
  }
  if (next === 'strategy' && model) {
    previewMap = model.state.map;
    renderStrategy();
  }
  if (next==='storage' && model) void enterInventory(warehouseSortSettings(model.state.warehouseSort).auto);
  else if (next==='market' && model) void openMarket();
  else if (next!=='storage' && next!=='market' && screens.has(next)) renderScreenContent(next);
  if (next==='lobby') void loadLoadout();
  document.title = next === 'lobby' ? '游戏大厅' : titles[next];
  window.scrollTo(0,0);
}

function goTo(next) {
  if (next==='profile' && model?.account?.kind!=='registered') {
    showGuestNotice(model?.account);
    return;
  }
  if (screen === next) return;
  const path = next === 'operators' ? '/operators' : next === 'lobby' ? '/' : '/#'+next;
  history.pushState(null,'',path);
  showScreen(next);
}

function syncScreen() {
  const section = location.hash.slice(1);
  if (location.pathname === '/operators') return showScreen('operators');
  if (section==='profile' && model?.account?.kind!=='registered') return showScreen('lobby');
  if (section === 'strategy') return showScreen('strategy');
  return showScreen(screens.has(section) ? section : 'lobby');
}

function show(view) {
  if (!model) {
    notify('大厅数据尚未载入');
    return;
  }
  const {catalog, state} = model;
  const map = catalog.maps.find(item => item.id === state.map);
  const operator = catalog.operators.find(item => item.id === state.operator);
  $('panel-title').textContent = titles[view];
  content.replaceChildren();
  switch(view) {
    case 'maps': choices(catalog.maps,state.map,'map',item => item.description); break;
    case 'depart':
      textRow(map.name+' · '+map.mode);
      textRow(operator.name+' · '+(state.squad ? '补齐队友' : '单独行动'));
      renderDepartureInventory();
      const departButton=document.createElement('button');departButton.className='primary';departButton.textContent='开始行动';departButton.onclick=async()=>{panel.close();await startRaid()};content.append(departButton);
      const trial=document.createElement('button');trial.textContent='三维试炼 · 河岸前哨';trial.onclick=async()=>{panel.close();await startRaid('outpost-3d')};content.append(trial);
      const trialHint=document.createElement('p');trialHint.textContent='三维试炼为单人行动，对抗 AI 巡逻队；沿用当前随身装备，死亡损失与撤离收益正常结算。';content.append(trialHint);
      break;
    default: textRow(titles[view]+'将在后续版本开放。');
  }
  if (!panel.open) panel.showModal();
}

async function renderDepartureInventory() {
  const summary=document.createElement('p');
  summary.textContent='正在读取随身装备…';
  content.append(summary);
  try {
    const response=await fetch('/api/inventory');
    if (!response.ok) throw new Error();
    const {definitions,carried}=await response.json();
    const names=new Map(definitions.map(item=>[item.id,item.name]));
    const equipment=carried.filter(item=>item.at.slot).map(item=>names.get(item.item));
    summary.textContent='随身 '+carried.length+' 件 · '+(equipment.length ? equipment.join('、') : '未穿戴装备');
  } catch {
    summary.textContent='无法读取随身装备，请关闭后重试。';
  }
}

/* ---------- 配装卡：当前装备总价值 + 头盔 / 护甲 / 弹药品质标签 ---------- */

function loadoutTag(label, definition, colors) {
  const tag = node('span','loadout-tag',label);
  applyQuality(tag,qualityOf(definition),colors);
  return tag;
}

// 头 / 甲 / 枪格：有装备显示物品图标并铺品质色底，空槽复用仓库的头盔、护甲、武器占位图。
function fillLoadoutSlot(slot, definition, colors) {
  slot.replaceChildren();
  slot.removeAttribute('data-quality');
  slot.style.removeProperty('--item-quality');
  slot.style.removeProperty('--quality-ink');
  const image = new Image();
  image.alt = '';
  image.draggable = false;
  if (definition) {
    applyQuality(slot,qualityOf(definition),colors);
    setGameImage(image, definition.image, 'item:' + definition.id);
  } else {
    image.className = 'inv-placeholder';
    const name = slot.dataset.slot === 'weapon' ? 'weapon' : slot.dataset.slot;
    setGameImage(image, '/slot-placeholder/' + name + '.png');
  }
  slot.append(image);
}

async function loadLoadout() {
  const value = $('loadout-value');
  const tags = $('loadout-tags');
  try {
    const response = await fetch('api/inventory');
    if (!response.ok) throw new Error();
    const {definitions,carried=[],colors} = await response.json();
    const defs = new Map(definitions.map(item=>[item.id,item]));
    const definitionOf = unit => defs.get(unit.item);
    const total = carried.reduce((sum,unit)=>sum+(definitionOf(unit)?.value ?? 0),0);
    value.textContent = new Intl.NumberFormat('zh-CN').format(total);
    const worn = slot => carried.find(unit=>unit.at?.slot===slot);
    const helmet = worn('helmet');
    const armor = worn('armor');
    const weapon = worn('primary') ?? worn('secondary') ?? worn('sidearm') ?? worn('melee');
    const ammo = carried
      .filter(unit=>definitionOf(unit)?.type==='ammunition')
      .sort((a,b)=>(definitionOf(b)?.grade ?? 0)-(definitionOf(a)?.grade ?? 0)
        || (definitionOf(b)?.value ?? 0)-(definitionOf(a)?.value ?? 0))[0];
    const helmetLevel = helmet ? definitionOf(helmet)?.attributes?.protection : null;
    const armorLevel = armor ? definitionOf(armor)?.attributes?.protection : null;
    fillLoadoutSlot($('loadout-slot-helmet'),helmet && definitionOf(helmet),colors);
    fillLoadoutSlot($('loadout-slot-armor'),armor && definitionOf(armor),colors);
    fillLoadoutSlot($('loadout-slot-weapon'),weapon && definitionOf(weapon),colors);
    const next = [];
    if (helmetLevel) next.push(loadoutTag(helmetLevel+'头',definitionOf(helmet),colors));
    if (armorLevel) next.push(loadoutTag(armorLevel+'甲',definitionOf(armor),colors));
    if (ammo) next.push(loadoutTag(definitionOf(ammo).name,definitionOf(ammo),colors));
    tags.replaceChildren(...(next.length ? next : [node('span','loadout-empty','未穿戴装备')]));
  } catch {
    value.textContent = '—';
    tags.replaceChildren(node('span','loadout-empty','装备读取失败'));
  }
}

document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => {
  if (button.dataset.view==='loadout') goTo('storage');
  else show(button.dataset.view);
}));
document.querySelectorAll('[data-screen]').forEach(button => button.addEventListener('click',event => {
  if (button.matches('a') && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return;
  event.preventDefault();
  if (button.dataset.screen==='profile'&&model?.account?.channel==='toy'&&model.account.kind==='registered') {
    window.dispatchEvent(new Event('outpost:toy-profile-request'));
  }
  goTo(button.dataset.screen);
}));
window.addEventListener('outpost:toy-profile',event=>{
  if (model?.account?.channel!=='toy'||model.account.kind!=='registered') return;
  toyProfile=event.detail;
  renderAccount();
});
window.addEventListener('popstate',syncScreen);
addEventListener('outpost:raid-ended', () => { if (screen==='lobby') void loadLoadout(); });
syncScreen();
document.querySelectorAll('.confirm-operator').forEach(button => button.addEventListener('click', async () => {
  if (pending || !model) return;
  const buttons = [...document.querySelectorAll('.confirm-operator')];
  buttons.forEach(item => { item.disabled = true; });
  const saved = await update({operator:selectedOperator()});
  buttons.forEach(item => { item.disabled = false; });
  if (saved && screen === 'operators') goTo('lobby');
}));
$('screen-back').addEventListener('click', () => goTo('lobby'));
$('open-map').addEventListener('click', () => goTo('strategy'));
$('strategy-back').addEventListener('click', () => goTo('lobby'));
$('strategy-confirm').addEventListener('click', async () => {
  const button = $('strategy-confirm');
  if (pending || !model || button.disabled) return;
  button.disabled = true;
  const saved = await update({map: previewMap});
  if (saved) {
    notify('已部署至 ' + model.catalog.maps.find(item => item.id === previewMap).name);
    goTo('lobby');
  } else {
    button.disabled = false;
  }
});
$('squad').addEventListener('change', async event => {
  if (!await update({squad:event.target.checked})) event.target.checked = model?.state.squad ?? false;
});

try {
  const [response] = await Promise.all([fetch('api/lobby'), lobbyResources]);
  const result = await response.json();
  if (result.code==='PLAYER_BANNED') {
    showBan(result.ban);
  } else {
    if (!response.ok) throw new Error(result.error ?? '大厅加载失败，请刷新。');
    model = result;
    syncScreen();
    render();
    startActivity();
    void resumeRaid();
  }
} catch (error) {
  notify(error.message,{error:true});
} finally {
  await lobbyResources;
  finishGameLoading();
}


