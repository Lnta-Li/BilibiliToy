let dialog;

export function showReward({title='领取成功',text,items=[]}) {
  if (!dialog) {
    dialog=document.createElement('dialog');
    dialog.className='reward-dialog';
    dialog.setAttribute('aria-labelledby','reward-dialog-title');
    dialog.setAttribute('aria-describedby','reward-dialog-text');
    dialog.innerHTML=`
      <div class="reward-emblem" aria-hidden="true">
        <svg viewBox="0 0 64 64" fill="none">
          <path d="m32 2 26 15v30L32 62 6 47V17Z" stroke="currentColor" opacity=".4"/>
          <path d="m32 9 20 11.5v23L32 55 12 43.5v-23Z" stroke="currentColor" opacity=".65"/>
          <path class="reward-check" d="m22 32 7 7 14-15" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
          <path d="M32 0v8m0 48v8M2 15l7 4m46 26 7 4m0-34-7 4M9 45l-7 4" stroke="currentColor"/>
        </svg>
      </div>
      <h2 id="reward-dialog-title"></h2><p id="reward-dialog-text"></p>
      <ul class="reward-items"></ul>
      <form method="dialog"><button class="primary" autofocus>确定</button></form>`;
    document.body.append(dialog);
  }
  dialog.querySelector('h2').textContent=title;
  dialog.querySelector('p').textContent=text ?? '';
  const list=dialog.querySelector('ul');
  list.hidden=!items.length;
  list.replaceChildren(...items.map(item=>{
    const row=document.createElement('li');
    row.textContent=item;
    return row;
  }));
  if (!dialog.open) dialog.showModal();
}
