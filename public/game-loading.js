import {preloadImageGroup, pruneGameImageCache, setGameImage} from './game-assets.js';

const root = document.documentElement;
const progress = document.getElementById('game-progress');
const status = document.getElementById('game-loading-status');
const percent = document.getElementById('game-loading-percent');
const retry = document.getElementById('game-loading-retry');
const overlay = document.getElementById('game-loading');

export async function loadGameScene(group, title) {
  overlay.querySelector('h1').textContent = title;
  root.setAttribute('data-game-loading', '');
  for (;;) {
    retry.hidden = true;
    progress.removeAttribute('value');
    percent.textContent = '';
    status.textContent = '正在准备资源';
    try {
      await preloadImageGroup(group, (done, total) => {
        progress.value = done / total;
        percent.textContent = Math.floor(done / total * 100) + '%';
        status.textContent = '资源加载中';
      });
      return;
    } catch (error) {
      status.textContent = error.message;
      retry.hidden = false;
      await new Promise(resolve => retry.addEventListener('click', resolve, {once:true}));
    }
  }
}

export function finishGameLoading() {
  root.removeAttribute('data-game-loading');
  const portrait = matchMedia('(orientation: portrait)');
  if (root.dataset.device === 'mobile' && portrait.matches) {
    root.setAttribute('data-game-loading-complete', '');
    portrait.addEventListener('change', () => root.removeAttribute('data-game-loading-complete'), {once:true});
  }
}

export const lobbyResources = loadGameScene('lobby', '正在进入行动大厅').then(() => {
  status.textContent = '资源加载完成';
  for (const image of document.querySelectorAll('[data-game-image]')) {
    setGameImage(image, image.dataset.gameImage);
  }
  void pruneGameImageCache();
});
