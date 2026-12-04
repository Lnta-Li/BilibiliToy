const $ = id => document.getElementById(id);
const endpoint = '/api/admin/operators';
const form = $('operator-form');
const status = $('operator-status');
const records = $('operator-records');
const fields = ['name','fullName','shortName','role','bio'];
const imageFields = ['avatar','background'];
const previewUrls = new Map();
const imageTypes = new Set(['image/jpeg','image/png','image/webp']);
let roster = [];
let active;
let saving = false;

function imageUrl(path) {
  return path?.startsWith('media/') ? '/'+path : path;
}

function preview(key, file, saved) {
  const img = $('record-'+key);
  if (previewUrls.has(key)) URL.revokeObjectURL(previewUrls.get(key));
  previewUrls.delete(key);
  if (file) previewUrls.set(key,URL.createObjectURL(file));
  const source = previewUrls.get(key) ?? imageUrl(saved);
  img.hidden = !source;
  if (source) img.src = source;
  else img.removeAttribute('src');
}

function edit(operator) {
  if (saving) return;
  active = operator?.id;
  $('record-title').textContent = operator?.name || '添加干员';
  for (const key of fields) form.elements[key].value = operator?.[key] ?? (key === 'role' ? form.elements.role.options[0].value : '');
  for (const key of imageFields) {
    const input = form.elements[key];
    input.value = '';
    input.required = !operator?.[key]?.startsWith('media/');
    preview(key,null,operator?.[key]);
  }
  for (const button of records.children) button.setAttribute('aria-pressed',String(button.dataset.id === active));
  status.textContent = '';
  status.dataset.error = 'false';
  form.hidden = false;
}

function renderList() {
  records.replaceChildren();
  for (const operator of roster) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.id = operator.id;
    button.setAttribute('aria-pressed',String(operator.id === active));
    const avatar = new Image();
    avatar.src = imageUrl(operator.avatar);
    avatar.alt = '';
    avatar.loading = 'lazy';
    const label = document.createElement('span');
    label.textContent = operator.name+' · '+operator.role;
    button.append(avatar,label);
    button.addEventListener('click',() => edit(operator));
    records.append(button);
  }
}

$('add-operator').addEventListener('click',() => {edit();form.elements.name.focus();});
for (const key of imageFields) {
  const input = form.elements[key];
  input.addEventListener('change',() => {
    const file = input.files[0];
    const saved = roster.find(item => item.id === active)?.[key];
    if (file && (!imageTypes.has(file.type) || file.size > 10 * 1024 * 1024)) {
      input.value = '';
      preview(key,null,saved);
      status.textContent = '请选择 10 MB 以内的 JPG、PNG 或 WebP 图片。';
      status.dataset.error = 'true';
      return;
    }
    preview(key,file,saved);
    status.textContent = '';
    status.dataset.error = 'false';
  });
}

async function uploadImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const decoded = new Image();
    decoded.src = url;
    await decoded.decode();
  } catch {
    throw new Error('无法读取所选图片，请更换图片后重试。');
  } finally {
    URL.revokeObjectURL(url);
  }
  const response = await fetch('/api/admin/operator-images',{method:'POST',headers:{'Content-Type':file.type},body:file});
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '图片上传失败，请重试。');
  return result.path;
}

form.addEventListener('submit',async event => {
  event.preventDefault();
  if (saving) return;
  const entry = Object.fromEntries(fields.map(key => [key,form.elements[key].value]));
  const saved = roster.find(item => item.id === active);
  const files = imageFields.map(key => form.elements[key].files[0]);
  saving = true;
  $('save-operator').disabled = true;
  $('add-operator').disabled = true;
  for (const key of imageFields) form.elements[key].disabled = true;
  status.textContent = '正在保存…';
  status.dataset.error = 'false';
  try {
    for (const [index,key] of imageFields.entries()) {
      entry[key] = files[index] ? await uploadImage(files[index]) : saved?.[key];
    }
    const response = await fetch(active ? endpoint+'/'+active : endpoint,{method:active?'PUT':'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(entry)});
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    const operator = result.operator;
    const index = roster.findIndex(item => item.id === operator.id);
    if (index < 0) roster.push(operator);
    else roster[index] = operator;
    saving = false;
    edit(operator);
    renderList();
    status.dataset.error = 'false';
    status.textContent = '已保存，选择页下次打开时会加载新资料。';
  } catch(error) {
    status.textContent = error.message || '保存失败，请重试。';
    status.dataset.error = 'true';
  } finally {
    saving = false;
    $('save-operator').disabled = false;
    $('add-operator').disabled = false;
    for (const key of imageFields) form.elements[key].disabled = false;
  }
});

try {
  const response = await fetch(endpoint);
  if (!response.ok) throw new Error();
  const {operators,roles} = await response.json();
  roster = operators;
  for (const role of roles) form.elements.role.add(new Option(role,role));
  renderList();
  edit(roster[0]);
  $('add-operator').disabled = false;
} catch {
  status.textContent = '干员列表加载失败，请刷新后重试。';
  status.dataset.error = 'true';
}

