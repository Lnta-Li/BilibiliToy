import { prepareOperators, refreshDock, resetOperator, selectedOperator, setDockScale, setDockSize } from './operators.js';
import { closeMarket, currentBalance, openInventory, openMarket } from './inventory.js';
import { currencyName, defaultSecureAutoValue, hasValidSecureValue } from './inventory-model.js';
import { showToast as notify } from './toast.js';
import { closeItemMenu } from './item-menu.js';

const $ = id => document.getElementById(id);
const panel = $('panel');
const content = $('panel-content');
const backdrop = document.querySelector('.backdrop');
const shell = document.querySelector('.shell');
const titles = { profile:'用户资料', maps:'切换地图', storage:'仓库', operators:'特战干员', division:'部门', market:'交易行', workbench:'改枪台', mail:'邮件', settings:'玩家设置', loadout:'配装', depart:'出发准备' };
const number = new Intl.NumberFormat('zh-CN');
let model;
let pending = false;
let screen;
let rosterSnapshot;
let settingsTab = 'play';
let testSaveMeta;
const screens = new Set(['profile','storage','division','market','workbench','mail','settings']);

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

function setBackground(appearance) {
  if (!appearance?.lobbyBackground) return;
  backdrop.style.setProperty('--lobby-background', 'url(' + JSON.stringify(appearance.lobbyBackground) + ')');
}

function applyAppearance(appearance) {
  if (!appearance) return;
  setBackground(appearance);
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
      preview.src = item.image;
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

function render() {
  const {catalog, state} = model;
  const snapshot = JSON.stringify(catalog.operators);
  if (snapshot !== rosterSnapshot) {
    prepareOperators(catalog.operators,state.operator);
    rosterSnapshot = snapshot;
  }
  const map = catalog.maps.find(item => item.id === state.map);
  $('map-name').textContent = map.name;
  $('mode').textContent = map.mode;
  $('risk').textContent = map.risk;
  const operator = catalog.operators.find(item => item.id === state.operator);
  $('operator').textContent = operator.name;
  $('operator-avatar').src = operator.avatar;
  $('username').textContent = catalog.profile.name;
  $('coins').textContent = number.format(currentBalance() ?? catalog.profile.coins);
  $('squad').checked = state.squad;
  $('map-image').src = map.image;
  applyAppearance(model.appearance);
  if (screen==='storage') void openInventory();
  else if (screen==='market') void openMarket();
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
      textRow(model.catalog.profile.name,target);
      textRow(currencyName+' '+number.format(currentBalance() ?? model.catalog.profile.coins),target);
      break;
    case 'mail':
      textRow('暂无邮件。',target);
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
  $('inventory-screen').hidden = next !== 'storage';
  $('market-screen').hidden = next !== 'market';
  if (next!=='market') closeMarket();
  $('other-screen').hidden = !screens.has(next) || next==='storage' || next==='market';
  $('other-screen').classList.toggle('player-settings-screen',next==='settings');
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
  if (next==='storage' && model) void openInventory();
  else if (next==='market' && model) void openMarket();
  else if (next!=='storage' && next!=='market' && screens.has(next)) renderScreenContent(next);
  document.title = next === 'lobby' ? '游戏大厅' : titles[next];
  window.scrollTo(0,0);
}

function goTo(next) {
  if (screen === next) return;
  const path = next === 'operators' ? '/operators' : next === 'lobby' ? '/' : '/#'+next;
  history.pushState(null,'',path);
  showScreen(next);
}

function syncScreen() {
  const section = location.hash.slice(1);
  showScreen(location.pathname === '/operators' ? 'operators' : screens.has(section) ? section : 'lobby');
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
  goTo(button.dataset.screen);
}));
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
$('open-map').addEventListener('click', () => show('maps'));
$('squad').addEventListener('change', async event => {
  if (!await update({squad:event.target.checked})) event.target.checked = model?.state.squad ?? false;
});

try {
  const response = await fetch('api/lobby');
  if (!response.ok) throw new Error('大厅载入失败');
  model = await response.json();
  render();
} catch {
  notify('大厅加载失败，请刷新');
}


