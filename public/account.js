const guestDialog=document.getElementById('guest-account');
const loginDialog=document.getElementById('website-account');
const form=document.getElementById('website-account-form');
const status=document.getElementById('account-status');
const submit=form.querySelector('[type="submit"]');
const modes=[...form.querySelectorAll('[data-auth-mode]')];
let action='login';

async function accountRequest(method,body={}) {
  const response=await fetch('/api/auth/'+method,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
  });
  const result=await response.json().catch(()=>null);
  if (!response.ok) {
    if (result?.code==='PLAYER_BANNED') showBan(result.ban);
    throw new Error(result?.error ?? '账户服务暂不可用，请稍后再试。');
  }
}

export function showBan(ban) {
  if (!ban || document.getElementById('account-ban')) return;
  const dialog=document.createElement('dialog');
  dialog.id='account-ban';
  dialog.className='account-dialog';
  dialog.setAttribute('closedby','none');
  dialog.setAttribute('aria-labelledby','account-ban-title');
  dialog.setAttribute('aria-describedby','account-ban-info');
  const title=document.createElement('h2');
  title.id='account-ban-title';
  title.textContent='账户已封禁';
  const info=document.createElement('p');
  info.id='account-ban-info';
  const lines=['原因：'+(ban.reason||'未填写'),
    ban.permanent ? '封禁时长：永久' : '封禁时长：'+ban.days+' 天'];
  if (!ban.permanent) lines.push('距解封：'+ban.remainingDays+' 天');
  info.textContent=lines.join('\n');
  dialog.append(title,info);
  dialog.addEventListener('cancel',event=>event.preventDefault());
  dialog.addEventListener('close',()=>{if (!dialog.open) dialog.showModal();});
  window.addEventListener('keydown',event=>{
    if (event.key==='Escape'&&dialog.open) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  },true);
  document.body.append(dialog);
  dialog.showModal();
}

function selectMode(next) {
  action=next;
  status.textContent='';
  for (const mode of modes) mode.setAttribute('aria-pressed',String(mode.dataset.authMode===next));
  const registering=next==='register';
  submit.textContent=registering ? '注册并登录' : '登录';
  form.elements.password.autocomplete=registering ? 'new-password' : 'current-password';
  form.elements.password.minLength=registering ? 10 : 1;
  document.getElementById('account-password-hint').hidden=!registering;
}

export function showGuestNotice(account) {
  if (!account||guestDialog.open) return;
  document.getElementById('guest-account-title').textContent=account.guestNotice.title;
  document.getElementById('guest-account-body').textContent=account.guestNotice.body;
  const signIn=document.getElementById('guest-sign-in');
  signIn.textContent=account.channel==='toy' ? '使用哔哩哔哩账号' : '登录 / 注册';
  signIn.onclick=()=>{
    guestDialog.close();
    if (account.channel==='toy') {
      window.dispatchEvent(new Event('outpost:toy-sign-in'));
    } else {
      form.reset();
      selectMode('login');
      loginDialog.showModal();
    }
  };
  guestDialog.showModal();
}

export async function signOut() {
  await accountRequest('logout');
  location.replace(location.pathname);
}

for (const mode of modes) mode.addEventListener('click',()=>selectMode(mode.dataset.authMode));
document.getElementById('account-cancel').addEventListener('click',()=>loginDialog.close());
form.addEventListener('submit',async event=>{
  event.preventDefault();
  if (submit.disabled) return;
  submit.disabled=true;
  for (const mode of modes) mode.disabled=true;
  status.textContent=action==='register' ? '正在创建账户…' : '正在登录…';
  try {
    await accountRequest(action,{username:form.elements.username.value,password:form.elements.password.value});
    location.reload();
  } catch (error) {
    status.textContent=error.message;
  } finally {
    submit.disabled=false;
    for (const mode of modes) mode.disabled=false;
  }
});
