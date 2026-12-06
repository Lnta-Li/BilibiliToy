import {types,isStorageArea,isWarehouseItem,marketOrderLimit,currencyName,formatCoins,isBound} from './inventory-model.js';
import {showToast} from './toast.js';
import {setGameImage} from './game-assets.js';

const $=id=>document.getElementById(id);
const integers=new Intl.NumberFormat('zh-CN');
const dates=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const format=value=>integers.format(value);
const pageSize=36;

function element(tag,kind,text) {
  const node=document.createElement(tag);
  if (kind) node.className=kind;
  if (text!=null) node.textContent=text;
  return node;
}

function money(value,kind='',label='') {
  const amount=element('span',kind ? 'market-money '+kind : 'market-money');
  const display=formatCoins(value);
  if (display.endsWith('M')) amount.title=format(value)+' '+currencyName;
  const icon=new Image(14,14);
  icon.className='currency-icon';
  setGameImage(icon, 'icons/gold-icon.png');
  icon.alt=currencyName;
  icon.draggable=false;
  if (label) amount.append(document.createTextNode(label));
  amount.append(icon,document.createTextNode(display));
  return amount;
}

function image(item) {
  if (!item.image) return element('span','market-image-fallback',types[item.type]?.label ?? '物品');
  const node=new Image();
  node.alt='';
  node.loading='lazy';
  setGameImage(node, item.image, 'item:' + item.id);
  node.draggable=false;
  return node;
}

async function request(url,options) {
  const response=await fetch(url,options);
  const result=await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error),{result});
  return result;
}

function purchaseCost(tiers,quantity) {
  let remaining=quantity;
  const parts=tiers.map(tier=>{
    const count=Math.min(remaining,tier.quantity);
    remaining-=count;
    return count;
  });
  return {parts,total:remaining ? null : parts.reduce((total,count,index)=>total+count*tiers[index].price,0)};
}

export function fivePriceBands(tiers,reference,draft,allocated=[]) {
  const count=5;
  const price=Number.isSafeInteger(draft)&&draft>0 ? draft : null;
  const low=tiers[0]?.price ?? price ?? reference;
  const high=tiers.at(-1)?.price ?? low;
  const first=Math.min(low,price ?? low);
  const last=Math.max(high,price ?? high);
  const span=last-first || count-1;
  const bandOf=value=>Math.min(count-1,Math.floor((value-first)*count/span));
  const active=price==null ? -1 : bandOf(price);
  const bands=Array.from({length:count},(_,index)=>{
    const min=first+Math.ceil(span*index/count);
    const max=index===count-1 ? first+span : first+Math.ceil(span*(index+1)/count)-1;
    return {min,max,quantity:0,filled:0,active:index===active};
  });
  for (const [index,tier] of tiers.entries()) {
    const band=bands[bandOf(tier.price)];
    band.quantity+=tier.quantity;
    band.filled+=allocated[index] ?? 0;
  }
  return bands;
}

export function createMarketView({inventory,applyInventory,decorate}) {
  const screen=$('market-screen');
  const dialog=$('market-dialog');
  const search=$('market-search');
  const category=$('market-category');
  const sort=$('market-sort');
  const results=$('market-results');
  const sentinel=$('market-sentinel');
  const tabs=[...screen.querySelectorAll('[data-market-tab]')];
  let mode='buy';
  let limit=pageSize;
  let hasMore=false;
  let prices={};
  let expires=0;
  let timer;
  let accountTimer;
  let polling;
  let fetching;
  let active;
  let loadFailed=false;
  let cancelling=false;
  const stockFor=(item,id)=>inventory().state.items.filter(entry=>entry.item===item.id&&isStorageArea(entry.at.area)
    && !isBound(entry) && (id==null || entry.id===id)).length;

  category.add(new Option('全部类型',''));
  for (const [key,type] of Object.entries(types)) {
    if (!isWarehouseItem(key)) category.add(new Option(type.label,key));
  }

  function renderHistory() {
    const target=$('market-history');
    const trades=inventory().state.trades ?? [];
    target.replaceChildren();
    let more=false;
    for (const kind of ['buy','sell']) {
      const column=element('section','market-history-column');
      column.append(element('h3','',kind==='buy' ? '购买记录' : '出售记录'));
      const entries=trades.filter(trade=>trade.kind===kind || (kind==='sell'&&trade.kind==='agencySell'));
      more ||= entries.length>limit;
      for (const record of entries.slice(0,limit)) {
        const row=element('article','market-history-row');
        const details=element('div','market-history-details');
        details.append(element('strong','',record.name),element('small','',dates.format(record.time)+' · '+format(record.quantity)+' 件'
          +(record.kind==='agencySell' ? ' · 特勤处' : '')));
        row.append(image(record),details,money(record.total,'market-price'));
        column.append(row);
      }
      if (!entries.length) column.append(element('p','market-empty','暂无交易记录'));
      target.append(column);
    }
    return more;
  }

  function card(item,owned,summary,bound=false) {
    const action=mode;
    const button=element('button','market-card');
    button.type='button';
    button.disabled=bound;
    button.classList.toggle('is-bound',bound);
    button.title=bound ? item.name+' · 已绑定，仅可出售给特勤处' : item.name;
    const art=element('div','market-art');
    decorate(art,item);
    art.append(image(item));
    // 名称浮在图标区右上角，下方信息行只留类型与价格，卡片更紧凑
    art.append(element('strong','market-item-name',item.name));
    const details=element('div','market-card-details');
    // 手机端横向卡片需要名称在信息区里；桌面端隐藏这一份，用浮在图标上的那份
    details.append(element('strong','market-item-name market-item-name--inline',item.name));
    const meta=element('div','market-card-meta');
    meta.append(element('span','',action==='buy' ? types[item.type].label : (bound?'已绑定 ':'可上架 ')+format(owned)));
    const price=summary.ask;
    meta.append(price==null ? element('span','market-price','暂无在售') : money(price,'market-price'));
    details.append(meta);
    button.append(art,details);
    if (!bound) button.addEventListener('click',()=>openOrder(action,item));
    return button;
  }

  function renderListings() {
    const target=$('market-listings');
    const {listings=[],listingLimit=5,definitions}=inventory();
    const entries=new Map(definitions.map(item=>[item.id,item]));
    target.replaceChildren(element('h3','', '上架物品 '+listings.length+'/'+listingLimit));
    for (let index=0;index<listingLimit;index++) {
      const slot=element('div','market-listing-slot');
      const listing=listings[index];
      const item=entries.get(listing?.item);
      if (item) {
        const art=element('div','market-listing-art');
        decorate(art,item);
        art.append(image(item));
        const details=element('div','market-listing-details');
        details.append(element('strong','',item.name),element('span','market-order-note',format(listing.quantity)+' 件在售'));
        if (listing.min===listing.max) details.append(money(listing.min,'market-price'));
        else details.append(element('span','market-price',formatCoins(listing.min)+'–'+formatCoins(listing.max)+' '+currencyName));
        const cancel=element('button','','下架');
        cancel.type='button';
        cancel.disabled=cancelling;
        cancel.addEventListener('click',()=>cancelListing(item.id));
        slot.append(art,details,cancel);
      } else {
        slot.classList.add('is-empty');
        slot.append(element('span','','等待上架'));
      }
      target.append(slot);
    }
  }

  function render() {
    if (screen.hidden || !inventory()) return;
    const history=mode==='history';
    $('market-toolbar').hidden=history;
    $('market-history').hidden=!history;
    $('market-catalog').hidden=history;
    $('market-body').classList.toggle('is-selling',mode==='sell');
    $('market-listings').hidden=mode!=='sell';
    if (mode==='sell') renderListings();
    if (history) {
      hasMore=renderHistory();
      sentinel.hidden=!hasMore;
      return;
    }
    const owned=new Map();
    const bound=new Map();
    for (const entry of inventory().state.items) {
      if (!isStorageArea(entry.at.area)) continue;
      const counts=isBound(entry) ? bound : owned;
      counts.set(entry.item,(counts.get(entry.item) ?? 0)+1);
    }
    const term=search.value.trim().toLocaleLowerCase();
    const type=category.value;
    const entries=inventory().definitions.filter(item=>Object.hasOwn(prices,item.id)
      && (mode==='buy' || owned.has(item.id) || bound.has(item.id)) && (!type || type===item.type)
      && [item.name,item.source?.shortName,item.source?.category,item.source?.caliber].some(name=>String(name ?? '').toLowerCase().includes(term)));
    if (sort.value!=='default') {
      const price=item=>prices[item.id].ask;
      entries.sort((a,b)=>{
        const left=price(a),right=price(b);
        if (left==null || right==null) return Number(left==null)-Number(right==null);
        return sort.value==='low' ? left-right : right-left;
      });
    }
    const target=$('market-catalog');
    const rows=entries.flatMap(item=>[
      ...(mode==='buy'||owned.has(item.id) ? [{item,count:owned.get(item.id),bound:false}] : []),
      ...(mode==='sell'&&bound.has(item.id) ? [{item,count:bound.get(item.id),bound:true}] : [])
    ]);
    target.replaceChildren(...rows.slice(0,limit).map(row=>card(row.item,row.count,prices[row.item.id],row.bound)));
    hasMore=rows.length>limit;
    sentinel.hidden=!hasMore;
    if (!entries.length) {
      const text=!expires ? (loadFailed ? '无法加载物品。' : '正在读取行情…') : mode==='sell' && !owned.size ? '仓库中暂无可上架的物品' : '没有符合条件的物品';
      target.append(element('p','market-empty',text));
    }
  }

  function refresh() {
    if (fetching) return fetching;
    clearTimeout(timer);
    fetching=(async()=>{
      try {
        const result=await request('/api/market');
        prices=result.prices;
        expires=Date.now()+12000;
        loadFailed=false;
      } catch(error) {
        loadFailed=true;
        showToast(error.message || '行情读取失败，请重试。',{error:true});
      } finally {
        fetching=null;
        render();
        if (!screen.hidden) timer=setTimeout(refresh,12000);
      }
    })();
    return fetching;
  }

  function pollAccount() {
    if (polling) return;
    clearTimeout(accountTimer);
    polling=(async()=>{
      try {
        const account=await request('/api/market?mine=1');
        if (account.revision>inventory().state.revision) {
          const before=inventory().state.balance;
          applyInventory(await request('/api/inventory'));
          if (inventory().state.balance>before) showToast('挂单成交，'+currencyName+'已到账。');
          render();
        }
      } catch { /* The next poll can recover a transient network failure. */ }
      finally {
        polling=null;
        if (!screen.hidden) accountTimer=setTimeout(pollAccount,2500);
      }
    })();
  }

  async function cancelListing(item) {
    if (cancelling) return;
    cancelling=true;
    renderListings();
    try {
      const result=await request('/api/inventory',{
        method:'PATCH',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({kind:'marketCancel',item,revision:inventory().state.revision})
      });
      applyInventory(result);
      showToast('已下架，剩余物品已放回仓库。');
      void refresh();
    } catch(error) {
      if (error.result?.state) applyInventory(error.result);
      showToast(error.message || '下架失败。',{error:true});
    } finally {
      cancelling=false;
      render();
    }
  }

  function chartPainter(target,pick) {
    const columns=Array.from({length:5},()=>{
      const column=element(pick?'button':'div','market-column');
      if (pick) {
        column.type='button';
        column.addEventListener('click',()=>pick(Number(column.dataset.price)));
      }
      const well=element('div','market-bar-well');
      const bar=element('div','market-bar');
      const quantity=element('span','market-bar-quantity');
      const label=element('span','market-bar-price');
      bar.append(quantity);
      well.append(bar);
      column.append(well,label);
      target.append(column);
      return {column,bar,quantity,label};
    });
    return bands=>{
      const peak=Math.max(1,...bands.map(band=>band.quantity));
      for (const [index,band] of bands.entries()) {
        const {column,bar,quantity,label}=columns[index];
        const range=band.max>band.min ? format(band.min)+'–'+format(band.max) : format(band.min);
        column.setAttribute('aria-label',range+' '+currencyName+'，在售 '+format(band.quantity)+' 件');
        column.dataset.price=band.min;
        column.classList.toggle('is-active',band.active);
        if (pick) {
          column.disabled=band.max<band.min;
          column.setAttribute('aria-pressed',String(band.active));
          column.title=column.disabled ? '此档没有可用的整数单价' : '使用档位最低价 '+format(band.min);
        }
        label.textContent=formatCoins(band.min);
        quantity.textContent=format(band.quantity);
        bar.style.setProperty('--bar-height',band.quantity/peak*100+'%');
        bar.style.setProperty('--filled',band.quantity ? band.filled/band.quantity*100+'%' : '0%');
      }
    };
  }

  function renderOrder(order,notice='') {
    if (active!==order || !dialog.open) return;
    const {item,kind,quote,id}=order;
    const buying=kind==='buy';
    const agency=kind==='agency';
    const {state:{balance},listings=[],listingLimit=5}=inventory();
    const unit=id && inventory().state.items.find(entry=>entry.id===id);
    const hasContents=unit?.at.slot && inventory().state.items.some(entry=>entry.at.area===unit.at.slot);
    const full=!buying&&!agency&&listings.length>=listingLimit&&!listings.some(entry=>entry.item===item.id);
    const maximum=Math.min(marketOrderLimit,agency ? Number(!!unit&&!hasContents) : buying ? quote.stock : stockFor(item,id));
    const layout=element('div','market-order-layout');
    const chart=element('section','market-chart');
    const chartTitle=element('header','market-chart-title');
    chartTitle.append(element('h3','','当前在售'),quote?.ask==null
      ? element('span','',quote || order.quoteFailed ? '暂无报价' : '正在读取行情…')
      : money(quote.ask,'','最低价'));
    const graph=element('div',buying?'market-chart-bars':'market-chart-bars is-selling');
    graph.setAttribute('aria-label','各价位的在售数量');
    chart.append(chartTitle,graph);
    const form=element('form','market-order-side');
    const scroll=element('div','market-order-scroll');
    const art=element('div','market-art market-order-art');
    decorate(art,item);
    const itemTitle=element('h3','market-order-item-name',item.name);
    itemTitle.title=item.name;
    const appraisal=element('p','market-order-appraisal');
    appraisal.append(money(agency ? item.value : quote.referenceValue,'',types[item.type].label+' · 参考估值'));
    art.append(itemTitle,image(item),appraisal);
    const fields=element('div','market-order-fields');
    const price=element('input','');
    const paint=quote && chartPainter(graph,buying || agency ? null : value=>{
      price.value=value;
      update();
    });
    const suggestedPrice=quote && Math.max(quote.bounds.min,Math.min(quote.bounds.max,quote.ask ?? quote.referenceValue));
    if (id) {
      const destinations=element('div','market-sale-destinations');
      const choices=[['sell','上架交易行'],['agency','出售给特勤处']];
      for (const [destination,label] of choices) {
        const button=element('button','',label);
        button.type='button';
        button.setAttribute('aria-pressed',String(kind===destination));
        button.disabled=destination==='sell' && (!quote || !stockFor(item,id));
        if (button.disabled) button.title=unit && isBound(unit) ? '绑定物品仅可出售给特勤处' : '物品须在仓库且可交易';
        button.addEventListener('click',()=>{
          if (order.busy || order.kind===destination) return;
          order.kind=destination;
          order.scrollTop=scroll.scrollTop;
          renderOrder(order);
          $('market-confirm-content').querySelector('.market-sale-destinations button[aria-pressed="true"]')?.focus({preventScroll:true});
        });
        destinations.append(button);
      }
      fields.append(destinations);
    }
    if (!buying&&!agency) {
      price.id='market-order-price';
      price.type='number';
      price.min=quote.bounds.min;
      price.max=quote.bounds.max;
      price.step=1;
      price.required=true;
      price.value=order.price ?? suggestedPrice;
      const priceRow=element('div','market-quantity');
      const priceLabel=element('label','','出售单价');
      priceLabel.htmlFor=price.id;
      const priceControls=element('span','market-quantity-control');
      const decrease=element('button','','−');
      const increase=element('button','','+');
      decrease.type=increase.type='button';
      decrease.setAttribute('aria-label','降低单价');
      increase.setAttribute('aria-label','提高单价');
      const adjust=direction=>{
        const current=price.valueAsNumber || quote.ask || quote.referenceValue;
        const step=Math.max(1,Math.round(current*quote.steps/100));
        price.value=Math.max(quote.bounds.min,Math.min(quote.bounds.max,current+direction*step));
        update();
      };
      decrease.addEventListener('click',()=>adjust(-1));
      increase.addEventListener('click',()=>adjust(1));
      price.addEventListener('input',update);
      price.addEventListener('change',()=>{
        if (!price.validity.valid) showToast('单价范围 '+formatCoins(quote.bounds.min)+'–'+formatCoins(quote.bounds.max)+' '+currencyName+'。',{error:true});
      });
      priceControls.append(decrease,price,increase);
      priceRow.append(priceLabel,priceControls);
      fields.append(priceRow);
    }
    if (agency) {
      const priceRow=element('div','market-quantity');
      priceRow.append(element('span','','固定单价'),money(item.value,'market-price'));
      fields.append(priceRow);
    }
    const quantity=element('input','');
    quantity.id='market-order-quantity';
    quantity.type='number';
    quantity.min=1;
    quantity.max=maximum;
    quantity.step=1;
    quantity.required=true;
    quantity.value=maximum ? Math.max(1,Math.min(maximum,order.quantity)) : 0;
    quantity.disabled=!maximum;
    const quantityRow=element('div','market-quantity');
    const label=element('label','','数量');
    label.htmlFor=quantity.id;
    const control=element('span','market-quantity-control');
    const less=element('button','','−');
    const more=element('button','','+');
    less.type=more.type='button';
    less.setAttribute('aria-label','减少数量');
    more.setAttribute('aria-label','增加数量');
    less.addEventListener('click',()=>{quantity.stepDown(); update();});
    more.addEventListener('click',()=>{quantity.stepUp(); update();});
    control.append(less,quantity,more);
    quantityRow.append(label,control);
    fields.append(quantityRow);
    if (buying || (agency && hasContents)) {
      const note=element('p','market-order-note');
      if (buying) note.append(money(balance,'','余额'));
      else note.textContent='请先清空容器里的物品。';
      fields.append(note);
    }
    const footer=element('div','market-order-footer');
    const summary=element('div','market-order-total');
    const confirm=element('button','market-confirm',buying ? '确认购买' : agency ? '确认出售' : '确认上架');
    confirm.type='submit';
    footer.append(summary,confirm);
    scroll.append(art,fields);
    form.append(scroll,footer);
    layout.append(chart,form);
    $('market-confirm-content').replaceChildren(layout);
    scroll.scrollTop=order.scrollTop ?? 0;
    let previousWarning='';
    function update() {
      const count=quantity.valueAsNumber;
      const valid=Number.isInteger(count)&&count>=1&&count<=maximum;
      order.quantity=valid ? count : 1;
      const cost=valid && buying ? purchaseCost(quote.tiers,count) : null;
      const validPrice=buying || agency || price.validity.valid;
      const total=valid && validPrice ? (buying ? cost.total : (agency ? item.value : price.valueAsNumber)*count) : null;
      if (!buying&&!agency) order.price=price.value;
      order.total=total;
      const short=buying && total!=null && total>balance;
      less.disabled=!maximum || count<=1;
      more.disabled=!maximum || count>=maximum;
      confirm.disabled=order.busy || total==null || short || full;
      const chartPrice=buying ? null : agency ? Number(order.price ?? suggestedPrice) : price.valueAsNumber;
      if (paint) paint(fivePriceBands(quote.tiers,quote.referenceValue,chartPrice,cost?.parts));
      const totalLabel=buying ? '支付' : agency ? '立即到账' : '挂单总价';
      summary.replaceChildren(total==null ? totalLabel+' —' : money(total,'',totalLabel));
      const warning=short ? currencyName+'不足。' : full ? '五个上架格均已占用。'
        : !maximum&&!agency ? (buying ? '暂无在售。' : '仓库中已无可售物品。') : '';
      if (warning && warning!==previousWarning) showToast(warning,{error:true});
      previousWarning=warning;
    }
    quantity.addEventListener('input',update);
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      if (order.busy || confirm.disabled) return;
      order.busy=true;
      confirm.disabled=true;
      try {
        const result=await request('/api/inventory',{
          method:'PATCH',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({
            kind:buying?'marketBuy':agency?'agencySell':'marketSell',item:item.id,id,
            revision:inventory().state.revision,quantity:order.quantity,
            ...(buying ? {total:order.total} : agency ? {} : {price:price.valueAsNumber})
          })
        });
        applyInventory(result);
        if (active===order) dialog.close();
        showToast(buying ? '购买成功，物品已放入仓库。' : agency ? '已出售给特勤处，款项已到账。' : '已上架，成交后自动到账。');
        render();
        if (!agency) void refresh();
      } catch(error) {
        if (error.result?.state) applyInventory(error.result);
        if (error.result?.quote) order.quote=error.result.quote;
        order.busy=false;
        order.scrollTop=scroll.scrollTop;
        renderOrder(order,error.message||'交易失败，请重试。');
      }
    });
    update();
    if (notice) showToast(notice,{error:true});
  }

  function openWarehouseSale(item,unit) {
    const order={kind:'agency',item,id:unit.id,quantity:1,busy:false};
    active=order;
    $('market-dialog-title').textContent='出售物品';
    if (!dialog.open) dialog.showModal();
    renderOrder(order);
    request('/api/market?item='+encodeURIComponent(item.id)).then(({quote})=>{
      order.quote=quote;
      if (active===order && !order.busy) {
        order.scrollTop=$('market-confirm-content').querySelector('.market-order-scroll')?.scrollTop;
        renderOrder(order);
      }
    }).catch(error=>{
      if (active===order && !order.busy) {
        order.quoteFailed=true;
        order.scrollTop=$('market-confirm-content').querySelector('.market-order-scroll')?.scrollTop;
        renderOrder(order,error.message||'行情读取失败。');
      }
    });
  }

  async function openOrder(kind,item) {
    const order={kind,item,quantity:1,busy:false};
    active=order;
    $('market-dialog-title').textContent=kind==='buy'?'确认购买':'上架物品';
    $('market-confirm-content').replaceChildren(element('p','market-empty','正在读取行情…'));
    if (!dialog.open) dialog.showModal();
    try {
      const result=await request('/api/market?item='+encodeURIComponent(item.id));
      order.quote=result.quote;
      renderOrder(order);
    } catch(error) {
      if (active===order) {
        $('market-confirm-content').replaceChildren(element('p','market-empty','未能读取行情'));
        showToast(error.message||'行情读取失败。',{error:true});
      }
    }
  }

  function resetResults() {
    limit=pageSize;
    results.scrollTop=0;
    render();
  }
  function selectTab(tab) {
    mode=tab.dataset.marketTab;
    for (const peer of tabs) peer.setAttribute('aria-pressed',String(peer===tab));
    resetResults();
  }
  for (const tab of tabs) tab.addEventListener('click',()=>selectTab(tab));
  search.addEventListener('input',resetResults);
  category.addEventListener('change',resetResults);
  sort.addEventListener('change',resetResults);
  function loadNext() {
    if (!hasMore||screen.hidden) return;
    limit+=pageSize;
    render();
  }
  if (typeof IntersectionObserver==='function') {
    const observer=new IntersectionObserver(entries=>{
      if (entries.some(entry=>entry.isIntersecting)) loadNext();
    },{root:results,rootMargin:'0px 0px 320px 0px'});
    observer.observe(sentinel);
  } else {
    results.addEventListener('scroll',()=>{
      if (results.scrollHeight-results.scrollTop-results.clientHeight<=320) loadNext();
    },{passive:true});
  }
  $('market-close').addEventListener('click',()=>dialog.close());
  function outside(event) {
    const rect=dialog.getBoundingClientRect();
    return event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom;
  }
  let pressedOutside=false;
  dialog.addEventListener('pointerdown',event=>{pressedOutside=event.target===dialog&&outside(event);});
  dialog.addEventListener('click',event=>{
    if (pressedOutside&&event.target===dialog&&outside(event)) dialog.close();
    pressedOutside=false;
  });
  dialog.addEventListener('close',()=>{if (!dialog.open) active=null;});

  return {
    render,
    openWarehouseSale,
    browseCategory(type) {
      search.value='';
      category.value=type;
      selectTab(tabs.find(tab=>tab.dataset.marketTab==='buy'));
    },
    open() {
      render();
      pollAccount();
      if (!expires || expires<=Date.now()) return refresh();
      clearTimeout(timer);
      timer=setTimeout(refresh,Math.max(1000,expires-Date.now()+100));
    },
    close() {
      clearTimeout(timer);
      clearTimeout(accountTimer);
      if (dialog.open) dialog.close();
    }
  };
}
