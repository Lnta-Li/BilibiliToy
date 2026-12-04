import {types,slots,carriedAreas,transferTypes,warehouseCategories,qualities,isWeapon,qualityOf,defaultItemGap,defaultMobileItemGap,defaultItemHover} from './inventory-model.js';
import {openContainer,readContainer} from './container-designer.js';
import {createColorPicker} from './color-picker.js';
const $=id=>document.getElementById(id);
const colorPickers=new Map();
const form=$('operator-form');
const status=$('operator-status');
const fields=form.elements;
let items=[];
let current;
let busy=false;
let previewUrl;
let itemLimit=100;
const endpoint='/api/admin/items';
const deleteButton=$('item-delete');
const colorEndpoint='/api/admin/item-colors';
const colorForm=$('item-color-form');

async function request(path,options) {
  const response=await fetch(path,options);
  const result=await response.json();
  if(!response.ok) throw new Error(result.error||'请求失败。');
  return result;
}
const send=(path,method,data)=>request(path,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
const display=(message,error=false)=>{status.textContent=message;status.dataset.error=String(error);};
function thumbnail(file) {
  if(previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl=file ? URL.createObjectURL(file) : undefined;
  const src=previewUrl ?? (current?.image ? '/'+current.image : null);
  $('item-preview').hidden=!src;
  if(src) $('item-preview').src=src;
  else $('item-preview').removeAttribute('src');
}
function template(item) {
  const type=fields.type.value;
  const details=types[type];
  $('item-grade-label').hidden=isWeapon(type);
  const target=$('item-attributes');
  target.replaceChildren();
  for(const [key,label] of Object.entries(details.fields ?? {})) {
    const row=document.createElement('label');
    const input=document.createElement('input');
    input.type='number';
    input.min=key==='handling'||key==='stability' ? -10000 : 0;
    input.max=1000000;
    input.name='attribute-'+key;
    input.value=item?.attributes[key] ?? '';
    row.append(label,input);
    target.append(row);
  }
  $('item-container').hidden=!details.container;
  if(details.container) openContainer(type,item?.grid ?? {columns:3,rows:3});
}
function edit(item) {
  if (busy) return;
  current=item;
  form.hidden=false;
  deleteButton.hidden=!item;
  $('item-title').textContent=item?.name ?? '添加物品';
  $('item-source').textContent=item?.source ? [
    item.source.id ? '来源编号 '+item.source.id : '',
    item.source.category,
    item.source.grade!=null ? '品质 '+item.source.grade : '',
    item.source.weight!=null ? '重量 '+item.source.weight+' kg' : '',
    item.source.caliber ? '口径 '+item.source.caliber : '',
    item.source.magazine!=null ? '弹匣容量 '+item.source.magazine : '',
    item.source.damageRatio!=null ? '弹药伤害倍率 '+item.source.damageRatio+'%' : '',
    item.source.charge!=null ? '耐久容量 '+item.source.charge : '',
    item.source.repairPoints!=null ? '维修点数 '+item.source.repairPoints : '',
    item.source.useTime!=null ? '使用时间 '+item.source.useTime+' 秒' : '',
    item.source.location ? '使用地点 '+item.source.location : ''
  ].filter(Boolean).join(' · ') : '';
  fields.title.value=item?.name ?? '';
  fields.type.value=item?.type ?? 'collectible';
  fields.grade.value=item && !isWeapon(item.type) ? qualityOf(item) : '1';
  fields.width.value=item?.width ?? 1;
  fields.height.value=item?.height ?? 1;
  fields.value.value=item?.value ?? 0;
  fields.icon.value='';
  thumbnail();
  template(item);
  renderList();
}
function renderList() {
  const query=$('item-search').value.trim().toLowerCase();
  const list=$('item-records');
  list.replaceChildren();
  const matches=items.filter(item=>item.name.toLowerCase().includes(query));
  for(const item of matches.slice(0,itemLimit)) {
    const button=document.createElement('button');
    button.type='button';
    button.textContent=item.name+' · '+types[item.type].label;
    button.setAttribute('aria-pressed',String(item.id===current?.id));
    button.addEventListener('click',()=>edit(item));
    list.append(button);
  }
  if(matches.length>itemLimit) {
    const more=document.createElement('button');
    more.type='button';
    more.textContent='显示更多（'+itemLimit+' / '+matches.length+'）';
    more.addEventListener('click',()=>{const top=list.scrollTop;itemLimit+=100;renderList();list.scrollTop=top;});
    list.append(more);
  }
}

for(const key of transferTypes) fields.type.add(new Option(types[key].label,key));
for (const [key,label,color] of qualities) {
  const row=document.createElement('div');
  row.className='color-field-row';
  const caption=document.createElement('span');
  caption.textContent=label;
  const picker=createColorPicker({value:color});
  colorPickers.set(key,picker);
  row.append(caption,picker.element);
  $('item-color-fields').append(row);
  if (key!=='weapon') fields.grade.add(new Option(label,key));
}
const colorSubmit=colorForm.querySelector('button[type="submit"]');
const colorStatus=$('item-color-status');
async function loadColors() {
  try {
    const {colors,containerGap,itemGap=defaultItemGap,mobileItemGap=defaultMobileItemGap,itemHover=defaultItemHover}=await request(colorEndpoint);
    for (const [key,value] of Object.entries(colors)) colorPickers.get(key)?.setValue(value);
    colorForm.elements.containerGap.value=containerGap;
    colorForm.elements.itemGap.value=itemGap;
    colorForm.elements.mobileItemGap.value=mobileItemGap;
    colorForm.elements.itemHoverBrightness.value=itemHover.brightness;
    colorForm.elements.itemHoverBorderWidth.value=itemHover.borderWidth;
    colorStatus.dataset.error='false';
    colorStatus.textContent='当前生效的悬浮描边为 '+itemHover.borderWidth+' px。';
    colorSubmit.disabled=false;
  } catch(error) {colorStatus.textContent=error.message;colorStatus.dataset.error='true';}
}
colorForm.addEventListener('submit',async event=>{
  event.preventDefault();
  colorSubmit.disabled=true;
  try {
    const settings={
      containerGap:colorForm.elements.containerGap.valueAsNumber,
      itemGap:colorForm.elements.itemGap.valueAsNumber,
      mobileItemGap:colorForm.elements.mobileItemGap.valueAsNumber,
      itemHover:{
        brightness:colorForm.elements.itemHoverBrightness.valueAsNumber,
        borderWidth:colorForm.elements.itemHoverBorderWidth.valueAsNumber
      }
    };
    for (const [key] of qualities) settings[key]=colorPickers.get(key).getValue();
    const result=await send(colorEndpoint,'PUT',settings);
    if (typeof BroadcastChannel==='function') {
      const channel=new BroadcastChannel('inventory-colors');
      channel.postMessage(result);
      channel.close();
    }
    colorStatus.dataset.error='false';
    colorStatus.textContent='格子样式已保存，悬浮描边为 '+result.itemHover.borderWidth+' px。';
  } catch(error) {colorStatus.textContent=error.message;}
  finally {colorSubmit.disabled=false;}
});
void loadColors();
const warehouseForm=$('warehouse-settings-form');
const warehouseFields=warehouseForm.elements;
const warehouseSubmit=warehouseForm.querySelector('button[type="submit"]');
const warehouseStatus=$('warehouse-settings-status');
const warehouseEndpoint='/api/admin/warehouses';
const warehouseAllowed=new Map();
let warehouseSettings;
let editingWarehouse;

for (const [area,{label}] of Object.entries(warehouseCategories)) warehouseFields.area.add(new Option(label,area));
for (const type of transferTypes) {
  const label=document.createElement('label');
  const input=document.createElement('input');
  input.type='checkbox';
  label.append(input,types[type].label);
  $('warehouse-allowed-types').append(label);
  warehouseAllowed.set(type,input);
}

function readWarehouseSettings() {
  const {columns,rows,pattern}=warehouseFields;
  const layout=pattern.value.trim();
  warehouseSettings[editingWarehouse]={
    grid:{columns:columns.valueAsNumber,rows:rows.valueAsNumber,
      ...(layout ? {pattern:layout.toUpperCase().split(/\r?\n/).map(line=>line.trim())} : {})},
    allowed:[...warehouseAllowed].filter(([,input])=>input.checked).map(([type])=>type)
  };
}

function showWarehouseSettings(area) {
  editingWarehouse=area;
  const {grid,allowed}=warehouseSettings[area];
  warehouseFields.columns.value=grid.columns;
  warehouseFields.rows.value=grid.rows;
  warehouseFields.pattern.value=grid.pattern?.join('\n') ?? '';
  for (const [type,input] of warehouseAllowed) input.checked=allowed.includes(type);
}

request(warehouseEndpoint).then(({warehouses})=>{
  warehouseSettings=warehouses;
  showWarehouseSettings(warehouseFields.area.value);
  warehouseSubmit.disabled=false;
}).catch(error=>{warehouseStatus.textContent=error.message;warehouseStatus.dataset.error='true';});
warehouseFields.area.addEventListener('change',()=>{
  if (!warehouseSettings) return;
  readWarehouseSettings();
  showWarehouseSettings(warehouseFields.area.value);
});
warehouseForm.addEventListener('submit',async event=>{
  event.preventDefault();
  readWarehouseSettings();
  warehouseSubmit.disabled=true;
  const controls=[...warehouseFields].filter(control=>'disabled' in control && control!==warehouseSubmit);
  for (const control of controls) control.disabled=true;
  try {
    const {warehouses}=await send(warehouseEndpoint,'PUT',warehouseSettings);
    warehouseSettings=warehouses;
    showWarehouseSettings(editingWarehouse);
    if (typeof BroadcastChannel==='function') {
      const updates=new BroadcastChannel('inventory-warehouses');
      updates.postMessage('saved');
      updates.close();
    }
    warehouseStatus.dataset.error='false';
    warehouseStatus.textContent='分类仓库设置已保存。';
  } catch(error) {warehouseStatus.textContent=error.message;warehouseStatus.dataset.error='true';}
  finally {
    for (const control of controls) control.disabled=false;
    warehouseSubmit.disabled=false;
  }
});
const transferForm=$('transfer-rules-form');
const transferSubmit=transferForm.querySelector('button[type="submit"]');
const transferStatus=$('transfer-rules-status');
const transferEndpoint='/api/admin/transfer-rules';
const transferFields=new Map();
request(transferEndpoint).then(rules=>{
  for (const type of transferTypes) {
    const row=document.createElement('tr');
    const title=document.createElement('th');
    title.scope='row';
    title.textContent=types[type].label;
    row.append(title);
    const controls=rules.priorities[type].map((area,index)=>{
      const cell=document.createElement('td');
      const select=document.createElement('select');
      select.setAttribute('aria-label',types[type].label+'优先 '+(index+1));
      for (const key of carriedAreas) select.add(new Option(key==='pockets'?'口袋':slots[key][0],key));
      select.value=select.dataset.last=area;
      cell.append(select);
      row.append(cell);
      return select;
    });
    for (const select of controls) select.addEventListener('change',()=>{
      const other=controls.find(control=>control!==select&&control.value===select.value);
      if (other) other.value=select.dataset.last;
      for (const control of controls) control.dataset.last=control.value;
    });
    const allowCell=document.createElement('td');
    const allow=document.createElement('input');
    allow.type='checkbox';
    allow.setAttribute('aria-label','允许'+types[type].label+'放入安全箱');
    allow.checked=rules.secureAllowed.includes(type);
    allowCell.append(allow);
    row.append(allowCell);
    $('transfer-rule-rows').append(row);
    transferFields.set(type,{controls,allow});
  }
  transferSubmit.disabled=false;
}).catch(error=>{transferStatus.textContent=error.message;transferStatus.dataset.error='true';});
transferForm.addEventListener('submit',async event=>{
  event.preventDefault();
  transferSubmit.disabled=true;
  try {
    const priorities=Object.fromEntries([...transferFields].map(([type,{controls}])=>[type,controls.map(control=>control.value)]));
    const secureAllowed=[...transferFields].filter(([,entry])=>entry.allow.checked).map(([type])=>type);
    const result=await send(transferEndpoint,'PUT',{priorities,secureAllowed});
    if (typeof BroadcastChannel==='function') {
      const updates=new BroadcastChannel('inventory-transfer-rules');
      updates.postMessage(result);
      updates.close();
    }
    transferStatus.dataset.error='false';
    transferStatus.textContent='转移规则已保存。';
  } catch(error) {transferStatus.textContent=error.message;transferStatus.dataset.error='true';}
  finally {transferSubmit.disabled=false;}
});
const marketSettings=$('market-settings-form');
const marketSettingsButton=marketSettings.querySelector('button[type="submit"]');
const marketSettingsStatus=$('market-settings-status');
const marketSettingsEndpoint='/api/admin/market-settings';
request(marketSettingsEndpoint).then(result=>{
  marketSettings.elements.stepPercent.value=result.stepPercent;
  marketSettingsButton.disabled=false;
}).catch(error=>{marketSettingsStatus.textContent=error.message;marketSettingsStatus.dataset.error='true';});
marketSettings.addEventListener('submit',async event=>{
  event.preventDefault();
  marketSettingsButton.disabled=true;
  try {
    const result=await send(marketSettingsEndpoint,'PUT',{stepPercent:marketSettings.elements.stepPercent.valueAsNumber});
    marketSettingsStatus.dataset.error='false';
    marketSettingsStatus.textContent='已保存。出售单价每次调整 '+result.stepPercent+'%。';
  } catch(error) {marketSettingsStatus.textContent=error.message;marketSettingsStatus.dataset.error='true';}
  finally {marketSettingsButton.disabled=false;}
});
fields.type.addEventListener('change',()=>template());
fields.icon.addEventListener('change',()=>thumbnail(fields.icon.files[0]));
$('item-search').addEventListener('input',()=>{itemLimit=100;renderList();$('item-records').scrollTop=0;});
$('item-add').addEventListener('click',()=>{if(!busy){edit();fields.title.focus();}});
deleteButton.addEventListener('click',async()=>{
  if (busy || !current || !confirm('确定删除「'+current.name+'」？')) return;
  const {id,name}=current;
  busy=true;
  deleteButton.disabled=true;
  try {
    await request(endpoint+'/'+id,{method:'DELETE'});
    items=items.filter(item=>item.id!==id);
    busy=false;
    edit(items.find(item=>item.name.toLowerCase().includes($('item-search').value.trim().toLowerCase())));
    display('已删除「'+name+'」。');
  } catch(error) {display(error.message,true);}
  finally {busy=false;deleteButton.disabled=false;}
});
$('item-export').addEventListener('click',()=>{
  const url=URL.createObjectURL(new Blob([JSON.stringify(items,null,2)],{type:'application/json'}));
  const link=document.createElement('a');
  link.href=url;link.download='物品目录.json';link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
});
$('item-import').addEventListener('change',async event=>{
  const input=event.target;
  const file=input.files[0];
  if(!file||busy)return;
  busy=true;
  try{
    if(file.size>2*1024*1024)throw new Error('导入文件最大 2 MB。');
    const result=await send(endpoint+'/import','POST',JSON.parse(await file.text()));
    items=(await request(endpoint)).items;
    renderList();
    display('已导入 '+result.count+' 件新物品。');
  }catch(error){display(error.message,true);}
  finally{input.value='';busy=false;}
});
form.addEventListener('submit',async event=>{
  event.preventDefault();
  if(busy)return;
  busy=true;
  const submit=form.querySelector('[type=submit]');
  submit.disabled=true;
  display('正在保存…');
  try{
    const type=fields.type.value;
    const attributes=Object.fromEntries(Object.keys(types[type].fields??{}).map(key=>[key,fields['attribute-'+key].valueAsNumber]));
    let image=current?.image ?? '';
    const file=fields.icon.files[0];
    if(file) {
      if(file.size>10*1024*1024)throw new Error('图标不可超过 10 MB。');
      const result=await request('/api/admin/item-images',{method:'POST',headers:{'Content-Type':file.type},body:file});
      image=result.path;
    }
    const entry={name:fields.title.value,type,width:fields.width.valueAsNumber,height:fields.height.valueAsNumber,
      value:fields.value.valueAsNumber,image,attributes,grid:types[type].container ? readContainer() : null,
      ...(!isWeapon(type) ? {grade:Number(fields.grade.value)} : {})};
    const result=await send(current ? endpoint+'/'+current.id : endpoint,current?'PUT':'POST',entry);
    const index=items.findIndex(item=>item.id===result.item.id);
    if(index<0)items.push(result.item);
    else items[index]=result.item;
    busy=false;
    edit(result.item);
    display('已保存。重新打开仓库会读取更新后的物品库。');
  }catch(error){display(error.message,true);}
  finally{busy=false;submit.disabled=false;}
});
try{items=(await request(endpoint)).items;edit(items[0]);}
catch(error){display(error.message,true);}
