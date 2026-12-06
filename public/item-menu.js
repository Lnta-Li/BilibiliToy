import {itemActionLabels} from './inventory-model.js';

let openMenu;

export function closeItemMenu(restoreFocus=false) {
  if (!openMenu) return;
  const {menu,anchor,cleanup}=openMenu;
  openMenu=null;
  menu.remove();
  anchor.setAttribute('aria-expanded','false');
  cleanup();
  if (restoreFocus && anchor.isConnected) anchor.focus({preventScroll:true});
}

export function bindItemMenu(anchor,actionsFor,{beforeOpen}={}) {
  anchor.setAttribute('aria-haspopup','menu');
  anchor.setAttribute('aria-expanded','false');
  function show(x,y) {
    const actions=actionsFor();
    if (!actions.length) return;
    closeItemMenu();
    beforeOpen?.();
    const menu=document.createElement('div');
    menu.className='item-action-menu';
    menu.setAttribute('role','menu');
    menu.setAttribute('aria-label','物品操作');
    const buttons=actions.map(({id,label,run,disabled})=>{
      const button=document.createElement('button');
      button.type='button';
      button.setAttribute('role','menuitem');
      button.textContent=label ?? itemActionLabels[id];
      button.disabled=!!disabled;
      button.addEventListener('click',()=>{
        closeItemMenu(true);
        run();
      });
      menu.append(button);
      return button;
    }).filter(button=>!button.disabled);
    menu.tabIndex=-1;
    (anchor.closest('dialog[open]') ?? document.body).append(menu);
    menu.style.left=Math.max(4,Math.min(x,window.innerWidth-menu.offsetWidth-4))+'px';
    menu.style.top=Math.max(4,Math.min(y,window.innerHeight-menu.offsetHeight-4))+'px';
    anchor.setAttribute('aria-expanded','true');
    const outside=event=>{if (!menu.contains(event.target)) closeItemMenu();};
    const hide=()=>closeItemMenu();
    document.addEventListener('pointerdown',outside,true);
    document.addEventListener('scroll',hide,true);
    window.addEventListener('resize',hide);
    openMenu={menu,anchor,cleanup(){
      document.removeEventListener('pointerdown',outside,true);
      document.removeEventListener('scroll',hide,true);
      window.removeEventListener('resize',hide);
    }};
    menu.addEventListener('keydown',event=>{
      if (event.key==='Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeItemMenu(true);
      } else if (event.key==='Tab') {
        closeItemMenu(true);
      } else if (buttons.length&&['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
        event.preventDefault();
        const current=buttons.indexOf(document.activeElement);
        const next=event.key==='Home'?0 : event.key==='End'?buttons.length-1
          : (current+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;
        buttons[next].focus({preventScroll:true});
      }
    });
    (buttons[0] ?? menu).focus({preventScroll:true});
  }
  const atAnchor=()=>{
    const rect=anchor.getBoundingClientRect();
    show(rect.left,rect.bottom);
  };
  anchor.addEventListener('contextmenu',event=>{
    event.preventDefault();
    if (event.clientX||event.clientY) show(event.clientX,event.clientY);
    else atAnchor();
  });
  anchor.addEventListener('keydown',event=>{
    if (event.key==='ContextMenu'||(event.key==='F10'&&event.shiftKey)) {
      event.preventDefault();
      atAnchor();
    }
  });
  return show;
}
