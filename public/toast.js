let timer;

export function showToast(text,{error=false,duration=2800}={}) {
  const toast=document.getElementById('notice');
  if (!toast) return;
  const popover=typeof toast.showPopover==='function';
  clearTimeout(timer);
  if (popover && toast.matches(':popover-open')) toast.hidePopover();
  toast.textContent=text;
  toast.classList.toggle('is-error',error);
  if (!text) return;
  const owner=document.querySelector('dialog[open]') ?? document.body;
  if (toast.parentElement!==owner) owner.append(toast);
  if (popover) toast.showPopover();
  timer=setTimeout(()=>{
    if (popover && toast.matches(':popover-open')) toast.hidePopover();
    toast.textContent='';
  },duration);
}
