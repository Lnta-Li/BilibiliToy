const $=id=>document.getElementById(id);
const number=new Intl.NumberFormat('zh-CN');
const dates=new Intl.DateTimeFormat('zh-CN',{dateStyle:'medium',timeStyle:'short'});
const channels={website:'官网',toy:'Toy 平台'};
const channelButtons=[...document.querySelectorAll('[data-channel]')];
const status=$('users-status');
const compose=$('compose-form');
const banForm=$('ban-form');
const guestForm=$('guest-settings-form');
let channel='website';
let page=1;
let search='';
let generation=0;
let active;
let recipient;
let banTarget;
let requestId;
let catalog;

function element(tag,text,className) {
  const node=document.createElement(tag);
  if (text!==undefined) node.textContent=text;
  if (className) node.className=className;
  return node;
}

function button(text,action) {
  const node=element('button',text);
  node.type='button';
  node.addEventListener('click',action);
  return node;
}

function setStatus(node,text,error=false) {
  node.textContent=text;
  node.dataset.error=String(error);
}

function timestamp(value,fallback='未知') {return value===null ? fallback : dates.format(value);}

function duration(seconds) {
  if (seconds<60) return seconds+' 秒';
  const hours=Math.floor(seconds/3600);
  return (hours ? hours+' 小时 ' : '')+Math.floor(seconds%3600/60)+' 分钟';
}

async function api(path,method='GET',body) {
  const response=await fetch('/api/admin/'+path,{method,headers:body ? {'Content-Type':'application/json'} : {},body:body ? JSON.stringify(body) : undefined});
  const result=await response.json().catch(()=>null);
  if (!response.ok) throw new Error(result?.error ?? '操作失败，请重试。');
  return result;
}

function rowFor(user) {
  const row=element('tr');
  const id=element('th');
  id.append(element('div',user.name || (user.kind==='guest' ? '游客' : 'B 站玩家')),
    element('small',user.id.slice(0,12),'user-id'));
  id.title=user.id;
  id.scope='row';
  row.append(id,element('td',number.format(user.totalAssets)),element('td',number.format(user.balance)),
    element('td',duration(user.playSeconds)));
  const state=element('td');
  state.append(element('span',user.bannedAt ? '已封禁' : '正常',user.bannedAt ? 'user-state user-state--banned' : 'user-state'));
  const cell=element('td');
  const actions=element('div',undefined,'user-row-actions');
  actions.append(button('详情',()=>void showDetail(user.id)),
    button('发邮件',()=>void openCompose(user)),
    button(user.bannedAt ? '解封' : '封禁',()=>openBan(user)));
  cell.append(actions);
  row.append(state,cell);
  return row;
}

async function load(wanted=page) {
  const version=++generation;
  $('users-prev').disabled=$('users-next').disabled=true;
  setStatus(status,'正在读取用户列表…');
  try {
    const result=await api('users?'+new URLSearchParams({channel,page:wanted,search}));
    if (version!==generation) return;
    page=wanted;
    const rows=result.users.map(rowFor);
    if (!rows.length) {
      const row=element('tr');
      const empty=element('td','暂无符合条件的玩家。');
      empty.colSpan=6;
      row.append(empty);
      rows.push(row);
    }
    $('users-table').replaceChildren(...rows);
    $('users-prev').disabled=page===1;
    $('users-next').disabled=page*result.pageSize>=result.total;
    setStatus(status,'共 '+number.format(result.total)+' 位玩家 · 第 '+page+' 页');
  } catch (error) {
    if (version===generation) setStatus(status,error.message,true);
  }
}

function detailsList(entries) {
  const list=element('dl',undefined,'user-details-grid');
  for (const [label,value] of entries) {
    const cell=element('div');
    cell.append(element('dt',label),element('dd',value));
    list.append(cell);
  }
  return list;
}

function detailItems(title,items) {
  const section=element('section',undefined,'fieldset');
  section.append(element('h3',title));
  const list=element('ul',undefined,'user-detail-items');
  for (const item of items) list.append(element('li',item));
  if (!items.length) list.append(element('li','暂无记录'));
  section.append(list);
  return section;
}

async function showDetail(id) {
  active=id;
  const dialog=$('user-detail');
  const details=$('user-details');
  const mail=$('detail-mail');
  const ban=$('detail-ban');
  mail.disabled=ban.disabled=true;
  details.replaceChildren(element('p','正在读取用户资料…'));
  if (!dialog.open) dialog.showModal();
  try {
    const {user,assets,lobby,mail:inbox}=await api('users/'+id);
    if (id!==active||!dialog.open) return;
    details.replaceChildren(detailsList([
      ['玩家编号',user.id],['账户名',user.name || (user.kind==='guest' ? '游客' : 'B 站玩家')],
      ['账户来源',channels[user.channel]],['账户类型',user.kind==='guest' ? '游客' : '正式账户'],
      ['注册时间',timestamp(user.registeredAt)],
      ['最后活跃',timestamp(user.lastSeen,'暂无记录')],['活跃时长',duration(user.playSeconds)],
      ['账户状态',user.bannedAt ? '已封禁 · '+timestamp(user.bannedAt) : '正常'],
      ['封禁原因',user.banReason||'—'],['总资产估值',number.format(user.totalAssets)+' 哈皮币'],
      ['哈皮币余额',number.format(assets.balance)],['库存估值',number.format(assets.warehouseValue)],
      ['在售道具估值',number.format(assets.listingValue)],['邮件',inbox.total+' 封 · '+inbox.unread+' 封未读'],
      ['当前干员',lobby.operator],['当前战区',lobby.map],['补齐队友',lobby.squad ? '开启' : '关闭']
    ]),
    detailItems('库存道具（'+user.itemCount+' 件）',assets.items.map(item=>item.name+' × '+item.quantity)),
    detailItems('在售挂单',assets.listings.map(item=>item.name+' × '+item.quantity+' · '+number.format(item.min)+'–'+number.format(item.max)+' 哈皮币')),
    detailItems('最近成交',assets.trades.slice(0,20).map(item=>
      timestamp(item.time)+' · '+(item.kind==='buy' ? '购入' : '售出')+' '+item.name+' × '+item.quantity+' · '+number.format(item.total)+' 哈皮币')));
    ban.textContent=user.bannedAt ? '解封' : '封禁';
    ban.classList.toggle('danger',!user.bannedAt);
    mail.onclick=()=>void openCompose(user);
    ban.onclick=()=>openBan(user);
    mail.disabled=ban.disabled=false;
  } catch (error) {
    if (id===active) details.replaceChildren(element('p',error.message));
  }
}

function openBan(user) {
  banTarget=user;
  banForm.reset();
  const banning=!user.bannedAt;
  $('ban-title').textContent=banning ? '封禁用户' : '解封用户';
  $('ban-player').textContent=channels[user.channel]+'玩家 '+user.id.slice(0,12);
  $('ban-submit').textContent=banning ? '确认封禁' : '确认解封';
  $('ban-submit').classList.toggle('danger',banning);
  $('reason-field').hidden=!banning;
  setStatus($('ban-status'),'');
  $('user-ban').showModal();
}

async function loadCatalog() {
  if (catalog) return catalog;
  const result=await api('items');
  catalog=new Map(result.items.map(item=>[item.name+' · '+item.id,item.id]));
  $('mail-item-options').replaceChildren(...[...catalog.keys()].map(label=>{
    const option=element('option');
    option.value=label;
    return option;
  }));
  return catalog;
}

function itemField(text,input) {
  const label=element('label',undefined,'field');
  label.append(element('span',text),input);
  return label;
}

function addAttachment() {
  const container=$('compose-items');
  if (container.childElementCount>=30) return;
  const row=element('div',undefined,'user-attachment-row');
  const item=element('input');
  item.setAttribute('list','mail-item-options');
  item.name='item';
  item.placeholder='搜索道具名称';
  item.required=true;
  const quantity=element('input');
  quantity.type='number';
  quantity.name='quantity';
  quantity.min='1';
  quantity.max='100';
  quantity.value='1';
  quantity.required=true;
  const remove=button('移除',()=>{
    row.remove();
    $('add-mail-item').disabled=false;
  });
  row.append(itemField('道具',item),itemField('数量',quantity),remove);
  container.append(row);
  $('add-mail-item').disabled=container.childElementCount>=30;
  item.focus();
}

async function openCompose(user) {
  recipient=user;
  requestId=crypto.randomUUID();
  compose.reset();
  $('compose-items').replaceChildren();
  $('mail-recipient').textContent='收件人 · '+channels[user.channel]+'玩家 '+user.id.slice(0,12);
  setStatus($('compose-status'),'');
  $('add-mail-item').disabled=true;
  $('user-compose').showModal();
  try {
    await loadCatalog();
    $('add-mail-item').disabled=false;
  } catch {
    setStatus($('compose-status'),'道具目录暂不可用，仍可发送正文和哈皮币。',true);
  }
}

$('guest-settings').addEventListener('click',async()=>{
  const dialog=$('guest-settings-dialog');
  const info=$('guest-settings-status');
  const save=guestForm.querySelector('[type="submit"]');
  save.disabled=true;
  guestForm.reset();
  setStatus(info,'正在读取游客说明…');
  dialog.showModal();
  try {
    const {guestNotice}=await api('users/settings');
    guestForm.elements.title.value=guestNotice.title;
    guestForm.elements.body.value=guestNotice.body;
    setStatus(info,'');
    save.disabled=false;
  } catch (error) {
    setStatus(info,error.message,true);
  }
});

guestForm.addEventListener('submit',async event=>{
  event.preventDefault();
  const save=guestForm.querySelector('[type="submit"]');
  if (save.disabled) return;
  save.disabled=true;
  try {
    const {title,body}=guestForm.elements;
    await api('users/settings','PUT',{title:title.value,body:body.value});
    $('guest-settings-dialog').close();
    setStatus(status,'游客说明已保存。');
  } catch (error) {
    setStatus($('guest-settings-status'),error.message,true);
  } finally {
    save.disabled=false;
  }
});

for (const control of channelButtons) control.addEventListener('click',()=>{
  channel=control.dataset.channel;
  for (const item of channelButtons) item.setAttribute('aria-pressed',String(item===control));
  $('users-table').replaceChildren();
  void load(1);
});
$('user-search').addEventListener('submit',event=>{
  event.preventDefault();
  search=event.currentTarget.elements.search.value.trim().toLowerCase();
  void load(1);
});
$('users-prev').addEventListener('click',()=>void load(page-1));
$('users-next').addEventListener('click',()=>void load(page+1));
$('add-mail-item').addEventListener('click',addAttachment);
for (const control of document.querySelectorAll('[data-close]')) control.addEventListener('click',()=>$(control.dataset.close).close());

banForm.addEventListener('submit',async event=>{
  event.preventDefault();
  const submit=$('ban-submit');
  if (submit.disabled) return;
  const {id,bannedAt}=banTarget;
  submit.disabled=true;
  try {
    await api('users/'+id+'/ban','PATCH',{banned:!bannedAt,reason:banForm.elements.reason.value});
    $('user-ban').close();
    if ($('user-detail').open) void showDetail(id);
    await load();
  } catch (error) {
    setStatus($('ban-status'),error.message,true);
  } finally {
    submit.disabled=false;
  }
});

compose.addEventListener('submit',async event=>{
  event.preventDefault();
  const submit=compose.querySelector('[type="submit"]');
  if (submit.disabled) return;
  const items=[...$('compose-items').children].map(row=>({
    id:catalog?.get(row.querySelector('[name="item"]').value),
    quantity:Number(row.querySelector('[name="quantity"]').value)
  }));
  if (items.some(item=>!item.id)) {
    setStatus($('compose-status'),'请从搜索结果中选择实际存在的道具。',true);
    return;
  }
  const fields=compose.elements;
  const id=recipient.id;
  submit.disabled=true;
  try {
    await api('users/'+id+'/mail','POST',{requestId,items,subject:fields.subject.value,body:fields.body.value,coins:Number(fields.coins.value)});
    $('user-compose').close();
    if ($('user-detail').open) void showDetail(id);
    setStatus(status,'邮件已发送给 '+channels[recipient.channel]+'玩家 '+id.slice(0,12)+'。');
  } catch (error) {
    setStatus($('compose-status'),error.message,true);
  } finally {
    submit.disabled=false;
  }
});

void load();
