const $ = id => document.getElementById(id);
const list = $('roster-list');
const background = $('roster-background');
const cards = new Map();
let active;
let pendingBackground;
let roster = [];

function show(operator) {
  cards.get(active?.id)?.setAttribute('aria-pressed','false');
  active = operator;
  cards.get(operator.id).setAttribute('aria-pressed','true');
  $('roster-name').textContent = operator.name;
  $('roster-identity').textContent = operator.fullName+' · '+operator.shortName;
  $('roster-role').textContent = operator.role;
  $('roster-bio').textContent = operator.bio;
  if (pendingBackground === operator.background) return;
  pendingBackground = operator.background;
  const preload = new Image();
  preload.src = operator.background;
  preload.decode().then(() => {
    if (pendingBackground === operator.background) background.src = preload.src;
  }).catch(() => {
    if (pendingBackground === operator.background) pendingBackground = undefined;
  });
}

export function prepareOperators(operators, selected) {
  roster = operators;
  cards.clear();
  list.replaceChildren();
  for (const operator of operators) {
    const button = document.createElement('button');
    button.className = 'roster-option';
    button.type = 'button';
    button.setAttribute('aria-pressed','false');
    button.setAttribute('aria-label',operator.name+' · '+operator.role);
    const avatar = new Image();
    avatar.loading = 'lazy';
    avatar.src = operator.avatar;
    avatar.alt = '';
    button.append(avatar);
    button.addEventListener('click',() => show(operator));
    cards.set(operator.id,button);
    list.append(button);
  }
  resetOperator(selected);
}

export function resetOperator(selected) {
  const operator = roster.find(item => item.id === selected) ?? roster[0];
  if (operator) show(operator);
  $('confirm-operator').disabled = !operator;
}

export function selectedOperator() {
  return active?.id;
}

