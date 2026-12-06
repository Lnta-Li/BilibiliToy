import {formatCoins} from './inventory-model.js';

const $=id=>document.getElementById(id);
const number=new Intl.NumberFormat('zh-CN');
const dates=new Intl.DateTimeFormat('zh-CN',{dateStyle:'medium',timeStyle:'short'});
const channels={website:'官网',toy:'Toy 平台'};
const channelButtons=[...document.querySelectorAll('[data-channel]')];
const status=$('users-status');
const compose=$('compose-form');
const banForm=$('ban-form');
const deleteForm=$('delete-form');
const guestForm=$('guest-settings-form');
const templateTitles={'starter-gear':'游客首登邮件',welcome:'成功注册邮件'};
let channel='website';
let page=1;
let search='';
let generation=0;
let active;
let targets=[];
let templateKey;
let banTargets=[];
let deleteTargets=[];
let requestId;
let catalog;
let catalogLabels;
const selection=new Map();
let pageUsers=new Map();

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
  if (!response.ok) throw new Error(result?.error || '操作失败，请重试。');
  return result;
}

function displayName(user) {return user.name || (user.kind==='guest' ? '游客' : 'B 站玩家');}

function syncSelection() {
  const boxes=[...$('users-table').querySelectorAll('input[data-user]')];
  const picked=boxes.filter(box=>box.checked).length;
  const all=$('select-all');
  all.checked=boxes.length>0&&picked===boxes.length;
  all.indeterminate=picked>0&&picked<boxes.length;
  $('batch-actions').hidden=!selection.size;
  $('batch-count').textContent='已选 '+selection.size+' 位玩家';
}

function rowFor(user) {
  const row=element('tr');
  const pick=element('td',undefined,'user-select');
  const box=element('input');
  box.type='checkbox';
  box.dataset.user=user.id;
  box.checked=selection.has(user.id);
  box.setAttribute('aria-label','选择 '+displayName(user));
  box.addEventListener('change',()=>{
    if (box.checked) selection.set(user.id,user);
    else selection.delete(user.id);
    syncSelection();
  });
  pick.append(box);
  const id=element('th');
  id.append(element('div',displayName(user)),element('small',user.id.slice(0,12),'user-id'));
  id.title=user.id;
  id.scope='row';
  row.append(pick,id,element('td',formatCoins(user.totalAssets)),element('td',formatCoins(user.balance)),
    element('td',timestamp(user.kind==='guest' ? user.firstSeen : user.registeredAt)),
    element('td',duration(user.playSeconds)));
  const state=element('td');
  state.append(element('span',user.bannedAt ? '已封禁' : '正常',user.bannedAt ? 'user-state user-state--banned' : 'user-state'));
  const cell=element('td');
  const actions=element('div',undefined,'user-row-actions');
  actions.append(button('详情',()=>void showDetail(user.id)),
    button('发邮件',()=>void openCompose([user])),
    button(user.bannedAt ? '解封' : '封禁',()=>openBan([user])),
    button('删除',()=>openDelete([user])));
  actions.lastElementChild.className='danger';
  cell.append(actions);
  row.append(state,cell);
  return row;
}

async function load(wanted=page) {
  const version=++generation;
  $('users-prev').disabled=$('users-next').disabled=true;
  setStatus(status,'正在读取用户列表…');
  selection.clear();
  pageUsers=new Map();
  syncSelection();
  try {
    const result=await api('users?'+new URLSearchParams({channel,page:wanted,search}));
    if (version!==generation) return;
    page=wanted;
    for (const user of result.users) pageUsers.set(user.id,user);
    const rows=result.users.map(rowFor);
    if (!rows.length) {
      const row=element('tr');
      const empty=element('td','暂无符合条件的玩家。');
      empty.colSpan=8;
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
  syncSelection();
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

function banState(user) {
  if (!user.ban) return '正常';
  return user.ban.permanent ? '已封禁 · 永久' : '已封禁 · '+timestamp(user.ban.until)+' 解封';
}

async function showDetail(id) {
  active=id;
  const dialog=$('user-detail');
  const details=$('user-details');
  const mail=$('detail-mail');
  const ban=$('detail-ban');
  const deletion=$('detail-delete');
  mail.disabled=ban.disabled=deletion.disabled=true;
  details.replaceChildren(element('p','正在读取用户资料…'));
  if (!dialog.open) dialog.showModal();
  try {
    const {user,assets,lobby,mail:inbox}=await api('users/'+id);
    if (id!==active||!dialog.open) return;
    details.replaceChildren(detailsList([
      ['玩家编号',user.id],['账户名',displayName(user)],
      ['账户来源',channels[user.channel]],['账户类型',user.kind==='guest' ? '游客' : '正式账户'],
      [user.kind==='guest' ? '首次登录时间' : '注册时间',timestamp(user.kind==='guest' ? user.firstSeen : user.registeredAt)],
      ['最后活跃',timestamp(user.lastSeen,'暂无记录')],['活跃时长',duration(user.playSeconds)],
      ['账户状态',banState(user)],
      ['封禁原因',user.banReason||'—'],['总资产估值',formatCoins(user.totalAssets)+' 哈皮币'],
      ['哈皮币余额',formatCoins(assets.balance)],['库存估值',formatCoins(assets.warehouseValue)],
      ['在售道具估值',formatCoins(assets.listingValue)],['邮件',inbox.total+' 封 · '+inbox.unread+' 封未读'],
      ['当前干员',lobby.operator],['当前战区',lobby.map],['补齐队友',lobby.squad ? '开启' : '关闭']
    ]),
    detailItems('库存道具（'+user.itemCount+' 件）',assets.items.map(item=>item.name+' × '+item.quantity)),
    detailItems('在售挂单',assets.listings.map(item=>item.name+' × '+item.quantity+' · '+formatCoins(item.min)+'–'+formatCoins(item.max)+' 哈皮币')),
    detailItems('最近成交',assets.trades.slice(0,20).map(item=>
      timestamp(item.time)+' · '+(item.kind==='buy' ? '购入' : '售出')+' '+item.name+' × '+item.quantity+' · '+formatCoins(item.total)+' 哈皮币')));
    ban.textContent=user.bannedAt ? '解封' : '封禁';
    ban.classList.toggle('danger',!user.bannedAt);
    mail.onclick=()=>void openCompose([user]);
    ban.onclick=()=>openBan([user]);
    deletion.onclick=()=>openDelete([user]);
    mail.disabled=ban.disabled=deletion.disabled=false;
  } catch (error) {
    if (id===active) details.replaceChildren(element('p',error.message));
  }
}

function describeTargets(list) {
  if (list.length===1) return displayName(list[0])+' · '+channels[list[0].channel];
  const banned=list.filter(user=>user.bannedAt).length;
  return '已选 '+list.length+' 位玩家'+(banned ? '（其中 '+banned+' 位已封禁）' : '');
}

function openBan(list) {
  banTargets=list;
  banForm.reset();
  const banning=list.some(user=>!user.bannedAt);
  $('ban-title').textContent=(list.length>1 ? '批量' : '')+(banning ? '封禁用户' : '解封用户');
  $('ban-player').textContent=describeTargets(list);
  $('ban-submit').textContent=banning ? '确认封禁' : '确认解封';
  $('ban-submit').classList.toggle('danger',banning);
  $('reason-field').hidden=!banning;
  $('ban-days-field').hidden=!banning;
  setStatus($('ban-status'),'');
  $('user-ban').showModal();
}

function openDelete(list) {
  deleteTargets=list;
  $('delete-player').textContent=describeTargets(list);
  setStatus($('delete-status'),'');
  $('user-delete').showModal();
}

async function loadCatalog() {
  if (catalog) return catalog;
  const result=await api('items');
  catalog=new Map(result.items.map(item=>[item.name+' · '+item.id,item.id]));
  catalogLabels=new Map([...catalog].map(([label,id])=>[id,label]));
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

function addAttachment(initial) {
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
  if (initial) {
    item.value=catalogLabels.get(initial.id) ?? initial.id;
    quantity.value=initial.quantity;
  }
  const remove=button('移除',()=>{
    row.remove();
    $('add-mail-item').disabled=false;
  });
  row.append(itemField('道具',item),itemField('数量',quantity),remove);
  container.append(row);
  $('add-mail-item').disabled=container.childElementCount>=30;
  if (!initial) item.focus();
}

async function openCompose(list,key) {
  targets=list ?? [];
  templateKey=key;
  requestId=crypto.randomUUID();
  compose.reset();
  const batch=targets.length>1;
  const submit=compose.querySelector('[type="submit"]');
  submit.disabled=Boolean(key);
  submit.textContent=key ? '保存邮件设置' : targets.length ? '发送邮件' : '确认群发';
  compose.elements.sender.disabled=Boolean(key);
  if (key) compose.elements.sender.value='system';
  $('compose-items').replaceChildren();
  $('compose-title').textContent=key ? templateTitles[key] : batch ? '批量发送邮件' : targets.length ? '发送邮件' : '群发邮件';
  $('mail-recipient').textContent=key
    ? (key==='starter-gear' ? '玩家首次建立存档时自动收到这封邮件。' : '玩家首次成功注册正式账户时自动收到这封邮件。')
    : batch ? '收件人 · 已选 '+targets.length+' 位玩家'
    : targets.length ? '收件人 · '+targets[0].name+' · '+targets[0].id.slice(0,12)
    : '收件人 · 当前全部玩家（含游客）';
  setStatus($('compose-status'),'');
  $('add-mail-item').disabled=true;
  $('user-compose').showModal();
  try {
    const [,data]=await Promise.all([loadCatalog(),key ? api('users/mail-templates/'+key) : null]);
    if (data) {
      const {template}=data;
      compose.elements.subject.value=template.subject;
      compose.elements.body.value=template.body;
      compose.elements.coins.value=template.coins;
      for (const item of template.items) addAttachment(item);
      submit.disabled=false;
    }
    $('add-mail-item').disabled=false;
  } catch {
    setStatus($('compose-status'),key ? '邮件设置暂时无法读取，请关闭后重试。'
      : '道具目录暂不可用，仍可发送正文和哈皮币。',true);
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
  $('account-time-heading').textContent=channel==='guests' ? '首次登录时间' : '注册时间';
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
$('add-mail-item').addEventListener('click',()=>addAttachment());
$('broadcast-mail').addEventListener('click',()=>void openCompose(null));
for (const control of document.querySelectorAll('[data-mail-template]')) {
  control.addEventListener('click',()=>void openCompose(null,control.dataset.mailTemplate));
}
for (const control of document.querySelectorAll('[data-close]')) control.addEventListener('click',()=>$(control.dataset.close).close());

$('select-all').addEventListener('change',event=>{
  const checked=event.currentTarget.checked;
  for (const box of $('users-table').querySelectorAll('input[data-user]')) box.checked=checked;
  selection.clear();
  if (checked) for (const user of pageUsers.values()) selection.set(user.id,user);
  syncSelection();
});

$('batch-mail').addEventListener('click',()=>void openCompose([...selection.values()]));
$('batch-ban').addEventListener('click',()=>openBan([...selection.values()]));
$('batch-unban').addEventListener('click',()=>openBan([...selection.values()].map(user=>({...user,bannedAt:1}))));
$('batch-delete').addEventListener('click',()=>openDelete([...selection.values()]));

$('cleanup-guests').addEventListener('click',async()=>{
  const dialog=$('cleanup-guests-dialog');
  const info=$('cleanup-info');
  const save=$('cleanup-form').querySelector('[type="submit"]');
  save.disabled=true;
  info.textContent='正在统计空游客…';
  setStatus($('cleanup-status'),'');
  dialog.showModal();
  try {
    const {count}=await api('users/cleanup-guests','POST',{confirmed:false});
    info.textContent=count ? '发现 '+number.format(count)+' 位从未产生进度的游客。' : '没有需要清理的空游客。';
    save.disabled=!count;
  } catch (error) {
    info.textContent='';
    setStatus($('cleanup-status'),error.message,true);
  }
});

$('cleanup-form').addEventListener('submit',async event=>{
  event.preventDefault();
  const save=event.currentTarget.querySelector('[type="submit"]');
  if (save.disabled) return;
  save.disabled=true;
  try {
    const {removed}=await api('users/cleanup-guests','POST',{confirmed:true});
    $('cleanup-guests-dialog').close();
    await load(1);
    setStatus(status,'已清理 '+number.format(removed)+' 位空游客。');
  } catch (error) {
    setStatus($('cleanup-status'),error.message,true);
  } finally {
    save.disabled=false;
  }
});

banForm.addEventListener('submit',async event=>{
  event.preventDefault();
  const submit=$('ban-submit');
  if (submit.disabled) return;
  const list=banTargets;
  const banning=list.some(user=>!user.bannedAt);
  submit.disabled=true;
  try {
    const days=Number(banForm.elements.days.value);
    if (list.length===1) {
      await api('users/'+list[0].id+'/ban','PATCH',{banned:banning,reason:banForm.elements.reason.value,days});
    } else {
      await api('users/batch','POST',{action:banning ? 'ban' : 'unban',ids:list.map(user=>user.id),
        reason:banForm.elements.reason.value,days});
    }
    $('user-ban').close();
    if ($('user-detail').open) void showDetail(list[0].id);
    await load();
    setStatus(status,(banning ? '已封禁 ' : '已解封 ')+list.length+' 位玩家。');
  } catch (error) {
    setStatus($('ban-status'),error.message,true);
  } finally {
    submit.disabled=false;
  }
});

deleteForm.addEventListener('submit',async event=>{
  event.preventDefault();
  const submit=deleteForm.querySelector('[type="submit"]');
  if (submit.disabled) return;
  const list=deleteTargets;
  submit.disabled=true;
  try {
    if (list.length===1) await api('users/'+list[0].id,'DELETE',{confirmation:list[0].id});
    else await api('users/batch','POST',{action:'delete',ids:list.map(user=>user.id),confirmed:true});
    $('user-delete').close();
    if ($('user-detail').open) $('user-detail').close();
    await load(1);
    setStatus(status,'已删除 '+list.length+' 位玩家。');
  } catch (error) {
    setStatus($('delete-status'),error.message,true);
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
  const list=targets;
  const key=templateKey;
  const draft={requestId,items,sender:fields.sender.value,subject:fields.subject.value,body:fields.body.value,coins:Number(fields.coins.value)};
  submit.disabled=true;
  try {
    const result=key ? await api('users/mail-templates/'+key,'PUT',draft)
      : list.length===1 ? await api('users/'+list[0].id+'/mail','POST',draft)
      : list.length ? await api('users/batch','POST',{action:'mail',ids:list.map(user=>user.id),...draft})
      : await api('users/broadcast','POST',draft);
    $('user-compose').close();
    if (list.length===1&&$('user-detail').open) void showDetail(list[0].id);
    setStatus(status,key ? templateTitles[key]+'已保存。'
      : list.length===1 ? '邮件已发送给 '+list[0].name+'。'
      : list.length ? '已向 '+list.length+' 位玩家发送邮件。'
      : '已群发给 '+number.format(result.recipients)+' 位玩家。');
  } catch (error) {
    setStatus($('compose-status'),error.message,true);
  } finally {
    submit.disabled=false;
  }
});

void load();
