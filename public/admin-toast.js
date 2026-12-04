// 后台操作提示：把各页面原有的状态元素（.status / .page-status）同步成顶部弹窗，
// 避免提示落在页面底部被忽略。只读取状态元素的文本和 data-error，不改各页面脚本的写入逻辑。

const sources = [...document.querySelectorAll('.status, .page-status')];

if (sources.length) {
  const stack = document.createElement('div');
  stack.className = 'toast-stack';
  // 状态元素本身带 role="status"，由它负责读屏播报，弹窗只做视觉呈现
  stack.setAttribute('aria-hidden', 'true');
  document.body.append(stack);

  const icons = {
    ok: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M3.2 8.5l3 3 6.6-6.8"/></svg>',
    error: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="8" cy="8" r="6.2"/><path d="M8 4.6v4.2M8 11.2v.2"/></svg>'
  };

  // 用户首次操作前不弹普通说明，避免页面加载时刷出一堆提示；加载失败属于错误，照常弹出
  let armed = false;
  for (const type of ['pointerdown', 'keydown', 'submit', 'input', 'change']) {
    document.addEventListener(type, () => { armed = true; }, {capture: true, passive: true});
  }

  const live = new Map();
  const MAX = 3;

  function dismiss(entry) {
    clearTimeout(entry.timer);
    entry.node.classList.add('toast--out');
    entry.node.addEventListener('animationend', () => entry.node.remove(), {once: true});
    setTimeout(() => entry.node.remove(), 400);
  }

  function hide(source) {
    const entry = live.get(source);
    if (!entry) return;
    live.delete(source);
    dismiss(entry);
  }

  function trim() {
    while (live.size > MAX) {
      const [source, entry] = live.entries().next().value;
      live.delete(source);
      dismiss(entry);
    }
  }

  function show(source) {
    const text = source.textContent.trim();
    if (!text) { hide(source); return; }
    const error = source.dataset.error === 'true';
    if (!armed && !error) return;

    let entry = live.get(source);
    if (!entry) {
      const node = document.createElement('div');
      node.className = 'toast';
      node.innerHTML = '<span class="toast-icon"></span><span class="toast-text"></span>';
      node.addEventListener('click', () => hide(source));
      stack.append(node);
      entry = {node, timer: 0};
      live.set(source, entry);
    }
    clearTimeout(entry.timer);
    entry.node.dataset.error = String(error);
    entry.node.querySelector('.toast-icon').innerHTML = error ? icons.error : icons.ok;
    entry.node.querySelector('.toast-text').textContent = text;
    entry.timer = setTimeout(() => hide(source), error ? 7000 : 3600);
    trim();
  }

  const observer = new MutationObserver(records => {
    const touched = new Set();
    for (const record of records) {
      const node = record.target.nodeType === 1 ? record.target : record.target.parentElement;
      const source = node?.closest?.('.status, .page-status');
      if (source) touched.add(source);
    }
    for (const source of touched) show(source);
  });

  for (const source of sources) {
    // 状态元素视觉上隐藏，文本仍由原脚本写入、仍可被读屏播报
    source.dataset.toastSource = 'true';
    observer.observe(source, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-error']
    });
  }
}
