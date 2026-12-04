import {createColorPicker} from './color-picker.js';

const endpoint = '/api/admin/settings/appearance';
const form = document.getElementById('background-form');
const input = document.getElementById('background-file');
const preview = document.getElementById('background-preview');
const label = document.getElementById('preview-label');
const save = document.getElementById('save-background');
const status = document.getElementById('save-status');
const interfaceForm = document.getElementById('interface-form');
const uiScale = document.getElementById('ui-scale');
const cellBackground = document.getElementById('empty-cell-background');
const cellBorderColor = document.getElementById('empty-cell-border-color');
const cellBorderWidth = document.getElementById('empty-cell-border-width');
const dockScale = document.getElementById('roster-dock-scale');
const cardWidth = document.getElementById('roster-card-width');
const cardHeight = document.getElementById('roster-card-height');
const mobileCardWidth = document.getElementById('roster-mobile-card-width');
const mobileCardHeight = document.getElementById('roster-mobile-card-height');
const interfaceSave = document.getElementById('save-interface');
const interfaceStatus = document.getElementById('interface-status');
const updates = typeof BroadcastChannel === 'function' ? new BroadcastChannel('toy-appearance') : null;
const backgroundPicker = createColorPicker({value:'#80808080'});
const borderPicker = createColorPicker({value:'#ffffff80'});
cellBackground.append(backgroundPicker.element);
cellBorderColor.append(borderPicker.element);
const types = new Set(['image/jpeg','image/png','image/webp']);
const maxSize = 10 * 1024 * 1024;
let settings;
let current = preview.getAttribute('src');
let selection;
let objectUrl;
let selectionVersion = 0;

function message(text, error = false) {
  status.textContent = text;
  status.dataset.error = String(error);
}

function interfaceMessage(text, error = false) {
  interfaceStatus.textContent = text;
  interfaceStatus.dataset.error = String(error);
}

function applyInterface(ui) {
  if (!ui?.emptyCell) return;
  uiScale.value = ui.scale;
  dockScale.value = ui.rosterDockScale ?? 1.2;
  cardWidth.value = ui.rosterCardWidth ?? 15;
  cardHeight.value = ui.rosterCardHeight ?? 15;
  mobileCardWidth.value = ui.rosterMobileCardWidth ?? 6;
  mobileCardHeight.value = ui.rosterMobileCardHeight ?? 6;
  backgroundPicker.setValue(ui.emptyCell.background);
  borderPicker.setValue(ui.emptyCell.borderColor);
  cellBorderWidth.value = ui.emptyCell.borderWidth;
}

function interfacePayload() {
  return {
    scale: Number(uiScale.value),
    rosterDockScale: Number(dockScale.value),
    rosterCardWidth: Number(cardWidth.value),
    rosterCardHeight: Number(cardHeight.value),
    rosterMobileCardWidth: Number(mobileCardWidth.value),
    rosterMobileCardHeight: Number(mobileCardHeight.value),
    emptyCell: {
      background: backgroundPicker.getValue(),
      borderColor: borderPicker.getValue(),
      borderWidth: Number(cellBorderWidth.value)
    }
  };
}

function resetPreview() {
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = undefined;
  selection = undefined;
  preview.src = current;
  label.textContent = '当前背景';
  save.disabled = true;
}

input.addEventListener('change', async () => {
  const version = ++selectionVersion;
  const file = input.files[0];
  resetPreview();
  message('');
  if (!file) return;
  if (!types.has(file.type) || file.size > maxSize) {
    input.value = '';
    message('请选择 10 MB 以内的 JPG、PNG 或 WebP 图片。', true);
    return;
  }
  const candidate = URL.createObjectURL(file);
  const image = new Image();
  image.src = candidate;
  try {
    await image.decode();
    if (version !== selectionVersion) {
      URL.revokeObjectURL(candidate);
      return;
    }
    objectUrl = candidate;
    selection = file;
    preview.src = candidate;
    label.textContent = '待保存预览';
    save.disabled = false;
  } catch {
    URL.revokeObjectURL(candidate);
    if (version !== selectionVersion) return;
    input.value = '';
    message('无法读取图片，请重新选择。', true);
  }
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!selection || save.disabled) return;
  save.disabled = true;
  input.disabled = true;
  message('正在保存…');
  try {
    const response = await fetch(endpoint + '/lobby-background', {
      method:'PUT',
      headers:{'Content-Type':selection.type},
      body:selection
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '保存失败，请重试。');
    settings = result;
    current = result.lobbyBackground;
    input.value = '';
    resetPreview();
    updates?.postMessage(result);
    message('已保存，游戏大厅背景已更新。');
  } catch (error) {
    save.disabled = false;
    message(error.message || '保存失败，请重试。', true);
  } finally {
    input.disabled = false;
  }
});

interfaceForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (!settings) return;
  interfaceSave.disabled = true;
  interfaceMessage('正在保存…');
  try {
    const response = await fetch(endpoint + '/interface', {
      method:'PUT',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify(interfacePayload())
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '保存失败，请重试。');
    settings = result;
    applyInterface(result.ui);
    updates?.postMessage(result);
    interfaceMessage('已保存，游戏界面已更新。');
  } catch (error) {
    interfaceMessage(error.message || '保存失败，请重试。', true);
  } finally {
    interfaceSave.disabled = false;
  }
});

input.disabled = true;
try {
  const response = await fetch(endpoint);
  if (!response.ok) throw new Error();
  settings = await response.json();
  current = settings.lobbyBackground;
  applyInterface(settings.ui);
  resetPreview();
  interfaceSave.disabled = false;
} catch {
  message('无法读取当前设置，请刷新后重试。', true);
  interfaceMessage('无法读取当前设置，请刷新后重试。', true);
} finally {
  input.disabled = false;
}
