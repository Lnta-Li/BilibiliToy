import {setGameImage} from './game-assets.js';
import { currencyName, formatCoins, applyQuality } from './inventory-model.js';
import { openInventory } from './inventory.js';
import { showReward } from './reward-dialog.js';
import { showBan } from './account.js';

const number=new Intl.NumberFormat('zh-CN');
const date=new Intl.DateTimeFormat('zh-CN',{dateStyle:'medium',timeStyle:'short'});
const listTime=new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
const attachIcon='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8.7 12.3 5.1-5.1a2 2 0 0 1 2.8 2.8l-6.6 6.6a3.5 3.5 0 0 1-5-5l7.7-7.7a5 5 0 0 1 7 7l-7.4 7.4"/><path d="M18 17v4m-2-2h4"/></svg>';

function element(tag,className,text) {
  const node=document.createElement(tag);
  if (className) node.className=className;
  if (text!==undefined) node.textContent=text;
  return node;
}

function button(text) {
  const node=element('button',null,text);
  node.type='button';
  return node;
}

function attachmentIcon() {
  const icon=element('span','mail-clip');
  icon.innerHTML=attachIcon;
  return icon;
}

async function request(path,body,method='PATCH') {
  const response=await fetch(path,body ? {method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : undefined);
  const result=await response.json();
  if (!response.ok) {
    if (result.code==='PLAYER_BANNED') showBan(result.ban);
    throw Object.assign(new Error(result.error ?? '邮件暂不可用。'),{code:result.code});
  }
  return result;
}

function unreadBadge(count) {
  const trigger=document.querySelector('.account [data-screen="mail"]');
  const badge=trigger.querySelector('.mail-count');
  badge.hidden=!count;
  badge.textContent=count>99 ? '99+' : number.format(count);
  trigger.setAttribute('aria-label',count ? '邮件，'+count+' 封未读' : '邮件');
}

export function startActivity() {
  let running=false;
  let banned=false;
  async function heartbeat() {
    if (document.hidden||running||banned) return;
    running=true;
    try {
      const result=await request('/api/activity',{},'POST');
      unreadBadge(result.unread);
    } catch (error) {
      if (error.code==='PLAYER_BANNED') banned=true;
    } finally {
      running=false;
    }
  }
  void heartbeat();
  setInterval(heartbeat,30_000);
  document.addEventListener('visibilitychange',heartbeat);
}

export function openMailbox(target) {
  const panel=element('div','mail-panel');
  const sidebar=element('section','mail-sidebar');
  sidebar.setAttribute('aria-label','邮件列表');
  const header=element('div','mail-list-head');
  const counter=element('span','mail-unread');
  const refresh=button('刷新');
  refresh.className='mail-refresh';
  header.append(counter,refresh);
  const list=element('div','mail-list');
  const pages=element('div','mail-pages');
  const previous=button('上一页');
  const next=button('下一页');
  previous.disabled=next.disabled=true;
  pages.append(previous,next);
  sidebar.append(header,list,pages);
  const detail=element('section','mail-detail');
  detail.setAttribute('aria-label','邮件正文');
  const notice=element('p','mail-notice');
  notice.setAttribute('role','status');
  panel.append(sidebar,detail,notice);
  target.replaceChildren(panel);

  let page=1;
  let selected;
  let messages=[];
  let reading=0;
  let loading=false;
  let claiming=false;
  let palette={};
  const current=()=>panel.isConnected;
  const updateUnread=count=>{
    unreadBadge(count);
    counter.textContent=count ? count+' 封未读' : '收件箱';
  };

  function renderList() {
    const focused=list.contains(document.activeElement) ? document.activeElement.dataset.id : null;
    const scroll=list.scrollTop;
    list.replaceChildren();
    for (const message of messages) {
      const row=button();
      row.className='mail-row';
      row.dataset.id=message.id;
      row.dataset.unread=String(message.readAt===null);
      row.setAttribute('aria-pressed',String(selected===message.id));
      const line=element('span','mail-row-title');
      line.append(element('strong',null,message.subject));
      if (message.hasAttachments && message.claimedAt===null) {
        const icon=attachmentIcon();
        icon.title='有未领取附件';
        icon.setAttribute('role','img');
        icon.setAttribute('aria-label','有未领取附件');
        line.append(icon);
      }
      const footer=element('span','mail-row-footer');
      const received=element('time','mail-row-time',listTime.format(message.createdAt));
      received.dateTime=new Date(message.createdAt).toISOString();
      received.title='收件时间 '+date.format(message.createdAt);
      footer.append(element('span','mail-row-state',message.readAt===null ? '未读' : '已读'),received);
      row.append(line,footer);
      row.addEventListener('click',()=>void read(message.id));
      list.append(row);
      if (message.id===focused) row.focus({preventScroll:true});
    }
    if (!messages.length) list.append(element('p','mail-empty','收件箱暂无邮件。'));
    list.scrollTop=scroll;
  }

  function openMessage(message) {
    const title=element('h2',null,message.subject);
    const time=element('time',null,date.format(message.createdAt));
    time.dateTime=new Date(message.createdAt).toISOString();
    const meta=element('p','mail-meta');
    const sender=element('span','mail-sender',message.sender==='system' ? '系统' : '开发者');
    sender.setAttribute('aria-label','发件人：'+sender.textContent);
    meta.append(sender,time);
    detail.replaceChildren(title,meta,element('div','mail-body',message.body));
    if (!message.hasAttachments) return;
    const attachments=element('section','mail-attachments');
    const heading=element('h3');
    heading.append(attachmentIcon(),document.createTextNode('附件'));
    const items=element('div','mail-attachment-list');
    const entries=message.items.map(item=>({key:item.id,name:item.name,quantity:item.quantity,assetPath:item.image,claimed:item.claimed,quality:item.quality}));
    if (message.coins) entries.unshift({key:'$coins',name:currencyName,quantity:message.coins,assetPath:'icons/gold-icon.png',claimed:message.coinsClaimed,quality:null});
    const claimButton=button(message.claimedAt===null ? '领取全部附件' : '已领取');
    claimButton.className='primary';
    claimButton.disabled=message.claimedAt!==null;
    for (const {key,name,quantity,assetPath,claimed,quality} of entries) {
      const card=button();
      card.className='mail-item';
      card.disabled=claimed;
      card.dataset.claimed=String(claimed);
      applyQuality(card,quality,palette);
      const count=key==='$coins' ? formatCoins(quantity) : number.format(quantity);
      card.title=name+' × '+count+(claimed ? '（已领取）' : '');
      card.setAttribute('aria-label',name+' × '+count+(claimed ? '，已领取' : '，点击领取'));
      const image=element('img');
      setGameImage(image, assetPath, 'item:' + key);
      image.alt='';
      const label=element('span','mail-item-name',name);
      card.append(image,label,element('strong',null,'× '+count));
      card.addEventListener('click',()=>void claim(message.id,key));
      items.append(card);
    }
    claimButton.addEventListener('click',()=>void claim(message.id));
    attachments.append(heading,items,claimButton);
    detail.append(attachments);
  }

  function accept(result) {
    if (result.colors) palette=result.colors;
    messages=messages.map(message=>message.id===result.message.id ? result.message : message);
    updateUnread(result.unread);
    renderList();
    if (selected===result.message.id) openMessage(result.message);
  }

  async function read(id) {
    selected=id;
    renderList();
    const version=++reading;
    notice.textContent='';
    detail.replaceChildren(element('p','mail-empty','正在读取邮件…'));
    try {
      const result=await request('/api/mail',{id,kind:'read'});
      if (current()&&version===reading) accept(result);
    } catch (error) {
      if (current()&&version===reading) notice.textContent=error.message;
    }
  }

  async function claim(id,attachment) {
    if (claiming) return;
    claiming=true;
    notice.textContent='正在领取附件…';
    try {
      const result=await request('/api/mail',{id,kind:'claim',attachment});
      if (current()) {
        accept(result);
        notice.textContent=result.reward ? '' : '附件已领取。';
      }
      if (result.reward) {
        document.getElementById('coins').textContent=formatCoins(result.reward.balance);
        void openInventory();
        const received=result.reward.items;
        if (result.reward.coins) received.unshift({name:currencyName,image:'icons/gold-icon.png',quantity:result.reward.coins,isCurrency:true});
        showReward({text:result.reward.text,items:received,colors:palette});
      }
    } catch (error) {
      if (current()) notice.textContent=error.message;
    } finally {
      claiming=false;
    }
  }

  async function load(wanted) {
    if (loading) return;
    loading=true;
    notice.textContent='正在读取收件箱…';
    try {
      const result=await request('/api/mail?page='+wanted);
      if (!current()) return;
      if (wanted!==page||!result.messages.some(message=>message.id===selected)) {
        selected=undefined;
        reading++;
        detail.replaceChildren(element('p','mail-empty',result.messages.length ? '选择邮件查看正文。' : '暂无邮件。'));
      }
      page=wanted;
      messages=result.messages;
      previous.disabled=page===1;
      next.disabled=!result.more;
      pages.hidden=page===1&&!result.more;
      updateUnread(result.unread);
      renderList();
      notice.textContent='';
    } catch (error) {
      if (current()) notice.textContent=error.message;
    } finally {
      loading=false;
    }
  }

  refresh.addEventListener('click',()=>void load(page));
  previous.addEventListener('click',()=>void load(page-1));
  next.addEventListener('click',()=>void load(page+1));
  void load(1);
}
