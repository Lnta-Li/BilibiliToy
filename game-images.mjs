export const imageExtension = /\.(?:avif|gif|ico|jpe?g|png|svg|webp)$/i;

export function lobbyImages(paths, {lobbyBackground, roster}) {
  return [...new Set([
    ...paths.map(path => path.replace(/^\//, '')).filter(path =>
      imageExtension.test(path) && /^(?:icons\/|safebox\/|slot-placeholder\/|media\/(?:items\/slots\/|maps\/|strategy\/|default-avatar\.svg$|guest-avatar-[12]\.png$))/.test(path)),
    'media/items/reference/18100000002.webp', // 近战武器槽位的占位素材。
    'media/outpost.jpg',
    lobbyBackground,
    ...roster.flatMap(({avatar, background}) => [avatar, background])
  ])];
}

export function levelImages(paths) {
  const groups = {};
  for (const path of paths) {
    const id = /^media\/levels\/([a-z0-9-]+)\//.exec(path)?.[1];
    if (id && imageExtension.test(path)) (groups['level:' + id] ??= []).push(path);
  }
  return groups;
}
