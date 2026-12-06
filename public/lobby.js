import { prepareOperators, refreshDock, resetOperator, selectedOperator, setDockScale, setDockSize } from './operators.js';
import { closeMarket, currentBalance, openInventory, openMarket } from './inventory.js';
import { currencyName, defaultSecureAutoValue, hasValidSecureValue } from './inventory-model.js';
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
const number = new Intl.NumberFormat('zh-CN');
let model;
let pending = false;
let screen;
let rosterSnapshot;
let settingsTab = 'play';
let toyProfile;
let testSaveMeta;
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
  if (avatarUrl && avatar.dataset.requested!==avatarUrl) {
    avatar.referrerPolicy='no-referrer';
    avatar.dataset.requested=avatarUrl;
    avatar.addEventListener('error',()=>setGameImage(avatar, 'media/default-avatar.svg'),{once:true});
    avatar.src=avatarUrl;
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
  $('coins').textContent = number.format(currentBalance() ?? catalog.profile.coins);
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
      textRow('个人中心正在开发。',target);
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

function renderTestSaveMeta() {
  const box = $('test-save-meta');
  if (!box) return;
  if (!testSaveMeta) {
    box.replaceChildren(node('span','settings-tag','读取测试存档…'));
    return;
  }
  if (testSaveMeta.error) {
    box.replaceChildren(node('span','settings-tag settings-tag--error','测试存档不可用'));
    return;
  }
  box.replaceChildren(
    node('span','settings-tag',number.format(testSaveMeta.items ?? 0)+' 件物品'),
    node('span','settings-tag',number.format(testSaveMeta.balance ?? 0)+' '+currencyName)
  );
}

async function loadTestSaveMeta() {
  if (!testSaveMeta) {
    try {
      const response = await fetch('/api/debug/test-save');
      const result = await response.json();
      if (!response.ok) throw new Error();
      testSaveMeta = result;
    } catch {
      testSaveMeta = {error:true};
    }
  }
  renderTestSaveMeta();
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
  const head = node('header','settings-page-head');
  head.append(
    node('p','settings-kicker','PLAYER / SETTINGS'),
    node('h1',null,'玩家设置'),
    node('p','settings-sub','管理玩法偏好与本地测试数据。')
  );
  main.append(head);

  /* 玩法 */
  const play = node('section','settings-pane');
  play.id = 'settings-pane-play';
  play.dataset.settingsPane = 'play';
  play.setAttribute('role','tabpanel');
  play.setAttribute('aria-labelledby','settings-tab-play');

  const form = node('form','settings-card');
  const playHead = node('header','settings-card-head');
  const playCopy = node('div');
  playCopy.append(
    node('p','settings-kicker','GAMEPLAY'),
    node('h2',null,'安全箱'),
    node('p','settings-sub','从容器或地面转入时，按估值自动放入安全箱。')
  );
  playHead.append(playCopy);

  const playBody = node('div','settings-card-body');
  const row = node('div','settings-row');
  const rowCopy = node('div','settings-row-copy');
  const label = node('label',null,'自动放入安全箱价值');
  label.htmlFor = 'secure-auto-value';
  rowCopy.append(label,node('p',null,'超过此估值的物品，在从右侧容器转入时优先进入安全箱。'));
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
  row.append(rowCopy,field);
  playBody.append(row);

  const playFoot = node('footer','settings-card-foot');
  const save = node('button','settings-save primary','保存设置');
  save.type = 'submit';
  playFoot.append(save);
  form.append(playHead,playBody,playFoot);
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if (!hasValidSecureValue(input.valueAsNumber)) return;
    save.disabled = true;
    if (await update({secureAutoValue:input.valueAsNumber})) notify('玩家设置已保存。');
    if (save.isConnected) save.disabled = false;
  });
  play.append(form);
  if (model.account?.channel==='website'&&model.account.kind==='registered') {
    const logout=node('button','settings-button','退出登录');
    logout.type='button';
    logout.addEventListener('click',async()=>{
      logout.disabled=true;
      try {await signOut();}
      catch (error) {notify(error.message,{error:true});logout.disabled=false;}
    });
    play.append(logout);
  }

  /* Debug */
  const debug = node('section','settings-pane');
  debug.id = 'settings-pane-debug';
  debug.dataset.settingsPane = 'debug';
  debug.setAttribute('role','tabpanel');
  debug.setAttribute('aria-labelledby','settings-tab-debug');

  const debugCard = node('article','settings-card settings-card--debug');
  const debugHead = node('header','settings-card-head');
  const debugCopy = node('div');
  debugCopy.append(
    node('p','settings-kicker','DEBUG'),
    node('h2',null,'测试存档'),
    node('p','settings-sub','把本地服务里的物品与哈皮币写入当前账户，用于验收仓库、交易行与干员配装。')
  );
  debugHead.append(debugCopy);

  const debugBody = node('div','settings-card-body');
  const note = node('div','settings-note');
  note.append(
    node('strong',null,'会覆盖当前物品与余额'),
    node('span',null,'导入后立即写入服务器存档，无法撤销；当前挂单会一并清空。')
  );
  const meta = node('div','settings-debug-meta');
  meta.id = 'test-save-meta';
  meta.append(node('span','settings-tag','读取测试存档…'));
  debugBody.append(note,meta);

  const debugFoot = node('footer','settings-card-foot');
  const apply = node('button','settings-save primary','添加测试存档');
  apply.type = 'button';
  apply.id = 'apply-test-save';
  const status = node('span','settings-debug-status');
  status.id = 'test-save-status';
  debugFoot.append(apply,status);
  debugCard.append(debugHead,debugBody,debugFoot);
  debug.append(debugCard);

  apply.addEventListener('click',async()=>{
    if (apply.disabled) return;
    apply.disabled = true;
    apply.textContent = '正在导入…';
    status.textContent = '';
    try {
      const response = await fetch('/api/debug/test-save',{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:'{}'
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '测试存档导入失败。');
      await openInventory();
      const balance = currentBalance();
      if (Number.isSafeInteger(balance)) $('coins').textContent = number.format(balance);
      const imported = result.imported ?? {};
      testSaveMeta = {items:imported.items ?? 0,balance:imported.balance ?? balance ?? 0};
      renderTestSaveMeta();
      const summary = '已导入 '+number.format(testSaveMeta.items)+' 件物品 · '+number.format(testSaveMeta.balance)+' '+currencyName;
      status.textContent = summary+'。';
      notify(summary+'。');
    } catch (error) {
      notify(error.message || '测试存档导入失败。',{error:true});
    } finally {
      if (apply.isConnected) {
        apply.disabled = false;
        apply.textContent = '添加测试存档';
      }
    }
  });

  const buttons = [];
  for (const [id,title,tag] of [['play','玩法','常规'],['debug','Debug','测试']]) {
    const button = node('button','settings-tab');
    button.type = 'button';
    button.id = 'settings-tab-'+id;
    button.dataset.settingsTab = id;
    button.setAttribute('role','tab');
    button.setAttribute('aria-controls','settings-pane-'+id);
    button.append(node('span',null,title),node('small',null,tag));
    button.addEventListener('click',()=>select(id));
    tabs.append(button);
    buttons.push(button);
  }

  function select(id) {
    settingsTab = id;
    for (const button of buttons) button.setAttribute('aria-selected',String(button.dataset.settingsTab===id));
    play.hidden = id!=='play';
    debug.hidden = id!=='debug';
  }

  main.append(play,debug);
  page.append(side,main);
  target.append(page);
  select(settingsTab);
  void loadTestSaveMeta();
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
  $('other-screen').classList.toggle('player-settings-screen',next==='settings');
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
  if (next==='storage' && model) void openInventory();
  else if (next==='market' && model) void openMarket();
  else if (next!=='storage' && next!=='market' && screens.has(next)) renderScreenContent(next);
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
      textRow('对局将在后续版本开放。');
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
  }
} catch (error) {
  notify(error.message,{error:true});
} finally {
  await lobbyResources;
  finishGameLoading();
}


