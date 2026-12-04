let active = null;

function closeActive() {
  if (!active) return;
  active.popover.hidden = true;
  active.trigger.setAttribute('aria-expanded','false');
  active = null;
}

document.addEventListener('pointerdown', event => {
  if (!active || active.popover.contains(event.target) || active.trigger.contains(event.target)) return;
  closeActive();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') closeActive();
});
addEventListener('resize', closeActive);
addEventListener('scroll', closeActive, true);

function clamp(value) {
  return Math.max(0, Math.min(1, value));
}

function parseColor(value) {
  if (typeof value !== 'string') return null;
  const hex = value.trim().match(/^#([0-9a-f]{6})([0-9a-f]{2})?$/i);
  if (hex) {
    return {
      r:parseInt(hex[1].slice(0,2),16),
      g:parseInt(hex[1].slice(2,4),16),
      b:parseInt(hex[1].slice(4,6),16),
      a:hex[2] ? parseInt(hex[2],16) / 255 : 1
    };
  }
  const rgb = value.trim().match(/^rgba?\(([^)]+)\)$/i);
  if (!rgb) return null;
  const parts = rgb[1].split(',').map(part => parseFloat(part));
  if (parts.length < 3 || !parts.slice(0,3).every(part => Number.isFinite(part))) return null;
  const alpha = parts.length > 3 && Number.isFinite(parts[3]) ? clamp(parts[3]) : 1;
  return {
    r:Math.max(0,Math.min(255,Math.round(parts[0]))),
    g:Math.max(0,Math.min(255,Math.round(parts[1]))),
    b:Math.max(0,Math.min(255,Math.round(parts[2]))),
    a:alpha
  };
}

function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r,g,b);
  const min = Math.min(r,g,b);
  const delta = max - min;
  let h = 0;
  if (delta) {
    if (max === r) h = ((g - b) / delta) % 6;
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return {h, s:max ? delta / max : 0, v:max};
}

function hsvToRgb(h, s, v) {
  const c = v * s;
  const x = c * (1 - Math.abs((h / 60) % 2 - 1));
  const m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r,g,b] = [c,x,0];
  else if (h < 120) [r,g,b] = [x,c,0];
  else if (h < 180) [r,g,b] = [0,c,x];
  else if (h < 240) [r,g,b] = [0,x,c];
  else if (h < 300) [r,g,b] = [x,0,c];
  else [r,g,b] = [c,0,x];
  return {
    r:Math.round((r + m) * 255),
    g:Math.round((g + m) * 255),
    b:Math.round((b + m) * 255)
  };
}

function hexPart(value) {
  return value.toString(16).padStart(2,'0');
}

export function createColorPicker({value, onChange} = {}) {
  const state = {h:0, s:0, v:0, a:1, format:'hex'};
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'color-trigger';
  trigger.setAttribute('aria-haspopup','dialog');
  trigger.setAttribute('aria-expanded','false');
  const triggerSwatch = document.createElement('span');
  triggerSwatch.className = 'color-trigger-swatch';
  const triggerValue = document.createElement('span');
  triggerValue.className = 'color-trigger-value';
  trigger.append(triggerSwatch,triggerValue);

  const field = document.createElement('div');
  field.className = 'color-field';
  field.append(trigger);

  let popover;
  let refs;
  let own = null;

  function current() {
    const rgb = hsvToRgb(state.h,state.s,state.v);
    return {
      ...rgb,
      a:state.a,
      hex:'#' + hexPart(rgb.r) + hexPart(rgb.g) + hexPart(rgb.b),
      hex8:'#' + hexPart(rgb.r) + hexPart(rgb.g) + hexPart(rgb.b) + hexPart(Math.round(state.a * 255)),
      css:'rgba(' + rgb.r + ',' + rgb.g + ',' + rgb.b + ',' + state.a.toFixed(3) + ')'
    };
  }

  function renderTrigger() {
    const color = current();
    triggerSwatch.style.setProperty('--cp-color', color.css);
    triggerValue.textContent = color.hex8;
  }

  function render(notify) {
    const color = current();
    if (refs) {
      refs.area.style.setProperty('--cp-hue', state.h);
      refs.areaThumb.style.left = (state.s * 100) + '%';
      refs.areaThumb.style.top = ((1 - state.v) * 100) + '%';
      refs.hueThumb.style.left = (state.h / 360 * 100) + '%';
      refs.alphaThumb.style.left = (state.a * 100) + '%';
      refs.alpha.style.setProperty('--cp-solid', 'rgb(' + color.r + ',' + color.g + ',' + color.b + ')');
      refs.preview.style.setProperty('--cp-color', color.css);
      const rgbaMode = state.format === 'rgba';
      refs.inputRow.hidden = rgbaMode;
      refs.channels.hidden = !rgbaMode;
      refs.formatLabel.hidden = rgbaMode;
      if (rgbaMode) {
        refs.channelR.value = String(color.r);
        refs.channelG.value = String(color.g);
        refs.channelB.value = String(color.b);
        refs.channelA.value = String(Math.round(state.a * 1000) / 1000);
      } else {
        refs.text.value = color.hex8;
      }
    }
    renderTrigger();
    if (notify) onChange?.(color.hex8);
  }

  function setValue(next) {
    const parsed = parseColor(next) ?? {r:128,g:128,b:128,a:0.5};
    const hsv = rgbToHsv(parsed.r,parsed.g,parsed.b);
    state.h = hsv.h;
    state.s = hsv.s;
    state.v = hsv.v;
    state.a = parsed.a;
    if (popover) render(false);
    else renderTrigger();
  }

  function bindSlider(element, apply) {
    element.addEventListener('pointerdown', event => {
      event.preventDefault();
      try { element.setPointerCapture(event.pointerId); } catch {}
      const update = move => {
        const rect = element.getBoundingClientRect();
        apply(clamp((move.clientX - rect.left) / rect.width));
        render(true);
      };
      update(event);
      const move = event => update(event);
      const end = () => {
        element.removeEventListener('pointermove',move);
        element.removeEventListener('pointerup',end);
        element.removeEventListener('pointercancel',end);
      };
      element.addEventListener('pointermove',move);
      element.addEventListener('pointerup',end);
      element.addEventListener('pointercancel',end);
    });
  }

  function buildPopover() {
    popover = document.createElement('div');
    popover.className = 'color-popover';
    popover.hidden = true;
    popover.setAttribute('role','dialog');
    popover.setAttribute('aria-label','颜色选择器');
    popover.innerHTML = `
      <div class="cp-area">
        <span class="cp-area-thumb"></span>
      </div>
      <div class="cp-row">
        <button type="button" class="cp-eyedropper" title="吸管取色" aria-label="吸管取色">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4l6 6-9 9H6v-5l8-10z"/><path d="M13 5l6 6"/></svg>
        </button>
        <span class="cp-preview"></span>
        <div class="cp-sliders">
          <div class="cp-slider cp-hue" role="slider" aria-label="色相" aria-valuemin="0" aria-valuemax="360" tabindex="0"><span class="cp-slider-thumb"></span></div>
          <div class="cp-slider cp-alpha" role="slider" aria-label="透明度" aria-valuemin="0" aria-valuemax="100" tabindex="0"><span class="cp-slider-thumb"></span></div>
        </div>
      </div>
      <div class="cp-value">
        <div class="cp-input-row">
          <input class="cp-text" type="text" spellcheck="false" aria-label="十六进制颜色">
        </div>
        <div class="cp-channels" hidden>
          <label class="cp-channel"><input class="cp-channel-input" type="text" inputmode="numeric" data-channel="r" aria-label="红色通道 R"><span>R</span></label>
          <label class="cp-channel"><input class="cp-channel-input" type="text" inputmode="numeric" data-channel="g" aria-label="绿色通道 G"><span>G</span></label>
          <label class="cp-channel"><input class="cp-channel-input" type="text" inputmode="numeric" data-channel="b" aria-label="蓝色通道 B"><span>B</span></label>
          <label class="cp-channel"><input class="cp-channel-input" type="text" inputmode="numeric" data-channel="a" aria-label="透明度通道 A"><span>A</span></label>
        </div>
        <button type="button" class="cp-format" title="切换十六进制 / RGBA" aria-label="切换颜色格式">
          <svg viewBox="0 0 10 16" width="10" height="16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 6l3-3 3 3"/><path d="M2 10l3 3 3-3"/></svg>
        </button>
        <span class="cp-format-label">十六进制</span>
      </div>
      <div class="cp-presets"></div>`;
    refs = {
      area:popover.querySelector('.cp-area'),
      areaThumb:popover.querySelector('.cp-area-thumb'),
      preview:popover.querySelector('.cp-preview'),
      hue:popover.querySelector('.cp-hue'),
      hueThumb:popover.querySelector('.cp-hue .cp-slider-thumb'),
      alpha:popover.querySelector('.cp-alpha'),
      alphaThumb:popover.querySelector('.cp-alpha .cp-slider-thumb'),
      text:popover.querySelector('.cp-text'),
      inputRow:popover.querySelector('.cp-input-row'),
      channels:popover.querySelector('.cp-channels'),
      channelR:popover.querySelector('[data-channel="r"]'),
      channelG:popover.querySelector('[data-channel="g"]'),
      channelB:popover.querySelector('[data-channel="b"]'),
      channelA:popover.querySelector('[data-channel="a"]'),
      formatLabel:popover.querySelector('.cp-format-label'),
      format:popover.querySelector('.cp-format'),
      presets:popover.querySelector('.cp-presets')
    };

    const area = refs.area;
    area.addEventListener('pointerdown', event => {
      event.preventDefault();
      try { area.setPointerCapture(event.pointerId); } catch {}
      const update = move => {
        const rect = area.getBoundingClientRect();
        state.s = clamp((move.clientX - rect.left) / rect.width);
        state.v = 1 - clamp((move.clientY - rect.top) / rect.height);
        render(true);
      };
      update(event);
      const move = event => update(event);
      const end = () => {
        area.removeEventListener('pointermove',move);
        area.removeEventListener('pointerup',end);
        area.removeEventListener('pointercancel',end);
      };
      area.addEventListener('pointermove',move);
      area.addEventListener('pointerup',end);
      area.addEventListener('pointercancel',end);
    });
    bindSlider(refs.hue, ratio => {state.h = ratio * 360;});
    bindSlider(refs.alpha, ratio => {state.a = ratio;});

    const commitText = () => {
      const parsed = parseColor(refs.text.value);
      if (!parsed) {
        render(false);
        return;
      }
      const hsv = rgbToHsv(parsed.r,parsed.g,parsed.b);
      state.h = hsv.h;
      state.s = hsv.s;
      state.v = hsv.v;
      state.a = parsed.a;
      render(true);
    };
    refs.text.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        commitText();
        refs.text.blur();
      }
    });
    refs.text.addEventListener('blur', commitText);
    refs.format.addEventListener('click', () => {
      state.format = state.format === 'hex' ? 'rgba' : 'hex';
      render(false);
      const target = state.format === 'rgba' ? refs.channelR : refs.text;
      target.focus();
      target.select();
    });
    const channelInputs = [refs.channelR,refs.channelG,refs.channelB,refs.channelA];
    const commitChannels = () => {
      const values = channelInputs.map(input => parseFloat(input.value));
      if (!values.every(Number.isFinite)) {
        render(false);
        return;
      }
      const [r,g,b] = values.slice(0,3).map(value => Math.max(0,Math.min(255,Math.round(value))));
      state.a = Math.max(0,Math.min(1,values[3]));
      const hsv = rgbToHsv(r,g,b);
      state.h = hsv.h;
      state.s = hsv.s;
      state.v = hsv.v;
      render(true);
    };
    for (const input of channelInputs) {
      input.addEventListener('change', commitChannels);
      input.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commitChannels();
        }
      });
    }

    const eyedropper = popover.querySelector('.cp-eyedropper');
    if ('EyeDropper' in window) {
      eyedropper.addEventListener('click', async () => {
        try {
          const result = await new EyeDropper().open();
          const parsed = parseColor(result.sRGBHex);
          if (!parsed) return;
          const hsv = rgbToHsv(parsed.r,parsed.g,parsed.b);
          state.h = hsv.h;
          state.s = hsv.s;
          state.v = hsv.v;
          render(true);
        } catch {}
      });
    } else {
      eyedropper.hidden = true;
    }

    for (const color of ['#000000','#404040','#808080','#c0c0c0','#ffffff','#e53935','#1e88e5','#43a047']) {
      const preset = document.createElement('button');
      preset.type = 'button';
      preset.className = 'cp-preset';
      preset.title = color;
      preset.style.setProperty('--cp-color', color);
      preset.addEventListener('click', () => {
        const parsed = parseColor(color);
        const hsv = rgbToHsv(parsed.r,parsed.g,parsed.b);
        state.h = hsv.h;
        state.s = hsv.s;
        state.v = hsv.v;
        render(true);
      });
      refs.presets.append(preset);
    }

    document.body.append(popover);
  }

  function open() {
    if (active && active !== own) closeActive();
    if (!popover) buildPopover();
    active = own;
    popover.hidden = false;
    trigger.setAttribute('aria-expanded','true');
    render(false);
    const rect = trigger.getBoundingClientRect();
    const width = popover.offsetWidth;
    const height = popover.offsetHeight;
    let left = rect.left;
    if (left + width > innerWidth - 10) left = Math.max(10,innerWidth - width - 10);
    let top = rect.bottom + 8;
    if (top + height > innerHeight - 10) top = Math.max(10,rect.top - height - 8);
    popover.style.left = left + 'px';
    popover.style.top = top + 'px';
  }

  trigger.addEventListener('click', () => {
    if (active === own) closeActive();
    else open();
  });

  own = {popover:null, trigger};
  Object.defineProperty(own,'popover',{get:() => popover});
  setValue(value);

  return {element:field, setValue, getValue:() => current().hex8};
}
