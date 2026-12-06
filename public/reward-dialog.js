import {setGameImage} from './game-assets.js';
import {applyQuality,formatCoins} from './inventory-model.js';

let dialog;
const number = new Intl.NumberFormat('zh-CN');

export function showReward({title='领取成功',text,items=[],colors}) {
  if (!dialog) {
    dialog=document.createElement('dialog');
    dialog.className='reward-dialog';
    dialog.setAttribute('aria-labelledby','reward-dialog-title');
    dialog.setAttribute('aria-describedby','reward-dialog-text');
    dialog.innerHTML=`
      <div class="reward-heading">
        <div class="reward-emblem" aria-hidden="true"><span></span></div>
        <div>
          <h2 id="reward-dialog-title"></h2>
          <p id="reward-dialog-text"></p>
        </div>
      </div>
      <ul class="reward-items" aria-label="已领取的物品" tabindex="0"></ul>
      <form method="dialog"><button class="primary" autofocus>确定</button></form>`;
    document.body.append(dialog);
  }
  dialog.querySelector('h2').textContent=title;
  dialog.querySelector('p').textContent=text ?? '';
  const list=dialog.querySelector('ul');
  list.hidden=!items.length;
  list.replaceChildren(...items.map(({id,name,image,quantity,quality,isCurrency})=>{
    const row=document.createElement('li');
    applyQuality(row,quality,colors);
    const count='×'+(isCurrency ? formatCoins(quantity) : number.format(quantity));
    row.title=name+' '+count;
    row.setAttribute('aria-label',row.title);
    const icon=new Image();
    icon.alt='';
    icon.draggable=false;
    setGameImage(icon,image,id ? 'item:'+id : undefined,'media/items/defaults/collectible.png');
    const amount=document.createElement('span');
    amount.textContent=count;
    amount.setAttribute('aria-hidden','true');
    row.append(icon,amount);
    return row;
  }));
  list.scrollTop=0;
  if (!dialog.open) dialog.showModal();
}
