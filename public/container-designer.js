import {containerBlocks,layoutFromBlocks} from './inventory-model.js';

const $=id=>document.getElementById(id);
const canvas=$('item-grid-preview');
const properties=$('container-properties');
const status=$('container-design-status');
const add=$('container-add');
const remove=$('container-remove');
const center=$('container-center');
const coordinates=['x','y','width','height'];
const inputs=Object.fromEntries(coordinates.map(key=>[key,$('block-'+key)]));
let type;
let original;
let blocks=[];
let selected=0;
let changed=false;
let drag;

function render(inspect=true) {
  const active=blocks[selected];
  const fixed=type==='warehouse';
  add.disabled=fixed||blocks.length>=36||!active;
  center.disabled=fixed||blocks.length<2;
  remove.disabled=fixed||blocks.length<2;
  properties.hidden=!active;
  canvas.replaceChildren();
  const width=Math.max(4,...blocks.map(b=>b.x+b.width));
  const height=Math.max(3,...blocks.map(b=>b.y+b.height));
  canvas.style.setProperty('--design-cols',width);
  canvas.style.setProperty('--design-rows',height);
  for(const [index,block] of blocks.entries()){
    const button=document.createElement('button');
    button.type='button';
    button.className='design-block';
    drawBlock(button,block);
    button.textContent=block.width+'×'+block.height;
    button.dataset.index=index;
    button.setAttribute('aria-label','区块 '+(index+1)+'，'+button.textContent);
    button.setAttribute('aria-pressed',String(index===selected));
    button.addEventListener('click',()=>{
      if(selected===index)return;
      selected=index;render();canvas.children[index]?.focus();
    });
    button.addEventListener('pointerdown',event=>{
      if(fixed||event.button!==0)return;
      selected=index;
      for(const node of canvas.children) node.setAttribute('aria-pressed',String(node===button));
      syncFields();
      const unit=canvas.getBoundingClientRect().width/width;
      drag={id:event.pointerId,button,index,unit,x:event.clientX,y:event.clientY,left:block.x,top:block.y};
      button.setPointerCapture(event.pointerId);
    });
    canvas.append(button);
  }
  try {
    const layout=active ? readContainer() : null;
    const cells=blocks.reduce((sum,b)=>sum+b.width*b.height,0);
    status.textContent=layout ? blocks.length+' 个区块 · '+cells+' 格' : '旧布局中存在非矩形分区，请保留原布局。';
    canvas.removeAttribute('data-invalid');
  } catch(error) {
    status.textContent=error.message;
    canvas.dataset.invalid='true';
  }
  if(inspect)syncFields();
}

function syncFields(){
  const block=blocks[selected];
  if(!block)return;
  $('container-block-title').textContent='区块 '+(selected+1);
  for(const key of coordinates)inputs[key].value=block[key];
  inputs.width.readOnly=inputs.x.readOnly=inputs.y.readOnly=type==='warehouse';
}

function drawBlock(button,block){
  for(const key of coordinates)button.style.setProperty('--block-'+key,block[key]);
}

canvas.addEventListener('pointermove',event=>{
  if(!drag||event.pointerId!==drag.id)return;
  const b=blocks[drag.index];
  const snap=value=>Math.round(value*2)/2;
  b.x=Math.max(0,Math.min(16-b.width,snap(drag.left+(event.clientX-drag.x)/drag.unit)));
  b.y=Math.max(0,Math.min(120-b.height,snap(drag.top+(event.clientY-drag.y)/drag.unit)));
  changed ||= b.x!==drag.left||b.y!==drag.top;
  drawBlock(drag.button,b);
  syncFields();
});
for(const eventName of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(eventName,event=>{
  if(!drag||event.pointerId!==drag.id)return;
  drag=null;
  render();
});

for(const key of coordinates)inputs[key].addEventListener('change',()=>{
  const block=blocks[selected];
  const value=inputs[key].valueAsNumber;
  if(!block||!Number.isFinite(value))return;
  block[key]=value;
  changed=true;
  render(false);
});
add.addEventListener('click',()=>{
  const bottom=Math.max(0,...blocks.map(item=>item.y+item.height));
  if(bottom>=120){status.textContent='底部空间不足，请先调整区块位置。';return;}
  blocks.push({x:0,y:Math.ceil(bottom),width:1,height:1});
  selected=blocks.length-1;changed=true;render();
  canvas.children[selected]?.focus();
});
remove.addEventListener('click',()=>{
  if(blocks.length<=1)return;
  blocks.splice(selected,1);selected=Math.min(selected,blocks.length-1);
  changed=true;render();
});
center.addEventListener('click',()=>{
  const row=blocks.filter(b=>b.y===blocks[selected].y).sort((a,b)=>a.x-b.x);
  const width=Math.max(...blocks.map(b=>b.x+b.width));
  const left=row[0].x;
  const right=Math.max(...row.map(b=>b.x+b.width));
  const delta=(Math.round((width-left-right)*1))/2;
  for(const block of row)block.x+=delta;
  changed=true;render();
});

export function openContainer(next,grid) {
  type=next;
  original=grid;
  blocks=containerBlocks(grid) ?? [];
  selected=0;
  changed=false;
  render();
}

export function readContainer() {
  return changed ? layoutFromBlocks(type,blocks) : original;
}
