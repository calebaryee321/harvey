/* global harvey */

const stackEl = document.getElementById('stack');
const cardsEl = document.getElementById('cards');
const cardTemplate = document.getElementById('card-template');
const statusEl = document.getElementById('status');
const statusText = document.getElementById('status-text');
const confirmEl = document.getElementById('confirm');
const confirmHeading = document.getElementById('confirm-heading');
const confirmText = document.getElementById('confirm-text');
const confirmCommand = document.getElementById('confirm-command');
const confirmWarning = document.getElementById('confirm-warning');
const confirmYes = document.getElementById('confirm-yes');
const confirmNo = document.getElementById('confirm-no');
const confirmAll = document.getElementById('confirm-all');
const confirmImage = document.getElementById('confirm-image');
const confirmPlace = document.getElementById('confirm-place');
const confirmContext = document.getElementById('confirm-context');
const confirmHint = document.getElementById('confirm-hint');
const robotEl = document.getElementById('robot');
const composerEl = document.getElementById('composer');
const inputEl = document.getElementById('input');
const micEl = document.getElementById('mic');
const sendEl = document.getElementById('send');
const menuButton = document.getElementById('menu-button');
const menuEl = document.getElementById('menu');
const modelEl = document.getElementById('model');
const speakEl = document.getElementById('speak');
const conversationEl = document.getElementById('conversation');
const signInEl = document.getElementById('sign-in');
const stopEl = document.getElementById('stop');

// Status strings from src/main.ts that a task card already conveys.
const QUIET_STATUSES = new Set([
  'Ready.', 'Working…', 'Done.', 'Error.', 'Stopped.',
  'Waiting for confirmation…', 'Confirmed.', 'Cancelled.'
]);
const STATE_LABELS = { running: 'Working', done: 'Done', waiting: 'Needs confirmation', failed: 'Failed or stopped' };
const INLINE_TITLE_MAX = 24;

const ROBOT_COLORS = {
  o: '#141838', B: '#5672f2', L: '#8099ff', D: '#3c53c9',
  V: '#20234a', W: '#e6ecff', E: '#7fe6f7', A: '#ffc145', G: '#5ff0a6'
};
const ROBOT_SPRITE = [
  '........ooooo.................',
  '.......oLLLLLo...ooooo........',
  '......oLLBBBBLo.oLLLLLo.......',
  '......oLBBBBBBLoLLBBBBLo......',
  '.....oLBBBBBBBBLLBBBBBDo......',
  '.....oLBBBBBBBBBBBBBBBDo......',
  '..oooLBBBBBBBBBBBBBBBBBBooo...',
  '.oLLLLBBBBBBBBBBBBBBBBBBLLLo..',
  '.oLBBBBVVVVVVVVVVVVVVVVBBBBLo.',
  'oLBBBBVVVVVVVVVVVVVVVVVVBBBDo.',
  'oLBBBBVVVVVVVVVVVVVVVVVVBBBBDo',
  'oBBBBBVVVVVVVVVVVVVVVVVVBBBBDo',
  '.oBBBBVVVVVVVVVVVVVVVVVVBBBDo.',
  '.oDBBBVVVVVVVVVVVVVVVVVVBBBDo.',
  '..oDBBVVVVVVVVVVVVVVVVVVBBDo..',
  '...oBBBVVVVVVVVVVVVVVVVBBDo...',
  '....oBBBBBDDBBBBBBDDBBBBDo....',
  '....oDDDDDooDDDDDDooDDDDDo....',
  '.....ooooDDDDDDDDDDDDoooo.....',
  '....oLBBoBBBWBBBBBBBDoBBDo....',
  '....oLBBoBBBBWBBBBBBDoBBDo....',
  '....oBBDoBBBWBBWWWBBDoBDDo....',
  '.....ooooDBBBBBBBBBBDoooo.....',
  '........oDDDDDDDDDDDDo........',
  '........ooBBBooooBBBoo........',
  '.........oDDDo..oDDDo.........',
  '.........ooooo..ooooo.........'
];
const ROBOT_EYES = {
  idle: { color: 'E', rects: [[8, 11, 1, 1], [12, 11, 1, 1], [9, 12, 3, 1], [17, 11, 1, 1], [21, 11, 1, 1], [18, 12, 3, 1]] },
  working: { color: 'E', rects: [[9, 10, 2, 3], [18, 10, 2, 3]] },
  alert: { color: 'A', rects: [[9, 9, 3, 4], [18, 9, 3, 4]] },
  listening: { color: 'G', rects: [[8, 11, 1, 2], [10, 10, 1, 4], [12, 11, 1, 2], [17, 11, 1, 2], [19, 10, 1, 4], [21, 11, 1, 2]] }
};
const PLACEHOLDERS = { off: 'Ask Harvey…', starting: 'Starting microphone…', listening: 'Listening…' };

let latest = null;
let busy = false;
let listening = false;
const expanded = new Set();

function svg(tag, attrs) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, String(value));
  return el;
}

function drawRobot() {
  ROBOT_SPRITE.forEach((row, y) => {
    for (let x = 0; x < row.length;) {
      let end = x + 1;
      while (row[end] === row[x]) end++;
      if (row[x] !== '.') robotEl.appendChild(svg('rect', { x, y, width: end - x, height: 1, fill: ROBOT_COLORS[row[x]] }));
      x = end;
    }
  });
  for (const [state, eyes] of Object.entries(ROBOT_EYES)) {
    const group = svg('g', { class: 'eyes eyes-' + state, fill: ROBOT_COLORS[eyes.color] });
    for (const [x, y, width, height] of eyes.rects) group.appendChild(svg('rect', { x, y, width, height }));
    robotEl.appendChild(group);
  }
}

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

function buildCards(thread) {
  const cards = [];
  for (const item of thread) {
    if (item.kind === 'user') {
      cards.push({ title: item.text, items: [] });
      continue;
    }
    if (!cards.length) cards.push({ title: 'Harvey', items: [] });
    cards[cards.length - 1].items.push(item);
  }
  return cards;
}

function cardState(card, isLast, state) {
  if (isLast && state.pendingConfirm) return 'waiting';
  if (isLast && state.busy) return 'running';
  return card.items.some(item => item.kind === 'error') ? 'failed' : 'done';
}

function cardSummary(card, cardStatus) {
  if (cardStatus === 'waiting') return 'Waiting for your confirmation';
  const last = card.items[card.items.length - 1];
  if (last) return last.text.replace(/\s+/g, ' ').trim();
  return cardStatus === 'running' ? 'Working…' : '';
}

function syncItems(body, items) {
  while (body.children.length > items.length) body.lastElementChild.remove();
  items.forEach((item, index) => {
    const row = body.children[index] || body.appendChild(document.createElement('p'));
    row.className = 'item item-' + item.kind;
    setText(row, item.text);
  });
}

function updateCard(el, card, cardStatus, open) {
  const inline = card.title.length <= INLINE_TITLE_MAX;
  el.className = 'card glass state-' + cardStatus + (inline ? ' inline' : '') + (open ? ' open' : '');
  el.querySelector('.card-head').setAttribute('aria-expanded', String(open));
  el.querySelector('.card-icon').setAttribute('aria-label', STATE_LABELS[cardStatus]);
  setText(el.querySelector('.card-title'), card.title);
  setText(el.querySelector('.card-sub'), cardSummary(card, cardStatus));
  const body = el.querySelector('.card-body');
  body.hidden = !open;
  if (open) syncItems(body, card.items);
}

function render() {
  const state = latest;
  const cards = buildCards(state.thread || []);
  if (cards.length < cardsEl.children.length) expanded.clear();
  while (cardsEl.children.length > cards.length) cardsEl.lastElementChild.remove();
  cards.forEach((card, index) => {
    const el = cardsEl.children[index] || cardsEl.appendChild(cardTemplate.content.firstElementChild.cloneNode(true));
    updateCard(el, card, cardState(card, index === cards.length - 1, state), expanded.has(index));
  });
  setText(statusText, state.status || '');
  statusEl.hidden = !state.status || (cards.length > 0 && QUIET_STATUSES.has(state.status));
}

function setDetail(el, text) {
  setText(el, text);
  el.hidden = !text;
}

/** The image is a PNG data URL made by the main process; the CSP allows no other image source. */
function renderConfirm(request) {
  const { message = '', place = '', context = '', image = '', command } = request || {};
  confirmEl.hidden = !request;
  setText(confirmHeading, command ? 'Harvey wants to run a terminal command' : 'Confirm');
  setText(confirmText, message);
  setDetail(confirmCommand, command ? command.text : '');
  // Risky and credential commands ask even after "Allow all", so they don't offer it.
  const warning = !command ? ''
    : command.risky ? 'This command can change or delete things on your Mac.'
    : command.credentials ? 'This command may read passwords or keys, so Harvey always asks.'
    : '';
  setDetail(confirmWarning, warning);
  confirmAll.hidden = !command || !!warning;
  setText(confirmYes, command ? 'Allow' : 'Confirm');
  setText(confirmNo, command ? 'Deny' : 'Cancel');
  setDetail(confirmPlace, place);
  setDetail(confirmContext, context);
  const src = image.startsWith('data:image/png;base64,') ? image : '';
  if ((confirmImage.getAttribute('src') || '') !== src) {
    if (src) confirmImage.setAttribute('src', src);
    else confirmImage.removeAttribute('src');
  }
  confirmImage.hidden = !src;
}

function renderModels(models, modelId) {
  const current = modelEl.value;
  modelEl.replaceChildren();
  for (const model of models) {
    const option = document.createElement('option');
    option.value = model.id;
    option.textContent = model.name;
    modelEl.appendChild(option);
  }
  modelEl.value = modelId || current || (models[0] && models[0].id) || '';
  modelEl.disabled = models.length === 0;
}

function updateSend() {
  sendEl.classList.toggle('stop', busy);
  sendEl.setAttribute('aria-label', busy ? 'Stop' : 'Send');
  sendEl.disabled = !busy && (listening || !inputEl.value.trim());
}

function setMenu(open) {
  menuEl.hidden = !open;
  menuButton.setAttribute('aria-expanded', String(open));
}

function applyState(state) {
  const wasListening = listening;
  // Measured before anything changes: the confirmation card and its hint shrink the stack too.
  const atBottom = stackEl.scrollHeight - stackEl.scrollTop - stackEl.clientHeight < 24;
  latest = state;
  busy = !!state.busy;
  listening = state.voice === 'starting' || state.voice === 'listening';
  // Cues that invite speech wait until the helper reports real sound.
  const hearing = state.voice === 'listening';
  render();
  renderConfirm(state.pendingConfirm);
  confirmHint.hidden = !(hearing && state.pendingConfirm);
  setText(confirmHint, state.confirmByVoice
    ? 'Listening… say yes or no.'
    : 'Listening… say cancel, or click ' + (state.pendingConfirm && state.pendingConfirm.command ? 'Allow' : 'Confirm') + '.');
  robotEl.dataset.state = hearing ? 'listening' : state.pendingConfirm ? 'alert' : busy ? 'working' : 'idle';
  renderModels(state.models || [], state.modelId || '');
  speakEl.checked = !!state.speak;
  speakEl.disabled = !state.speakSupported;
  conversationEl.checked = !!state.conversation;
  conversationEl.disabled = !state.voiceSupported;
  signInEl.disabled = state.auth === 'logged-in';
  signInEl.textContent = state.auth === 'logged-in' ? 'Signed in' : 'Sign in to Grok Build';
  stopEl.disabled = !busy;
  micEl.classList.toggle('on', hearing);
  micEl.classList.toggle('starting', state.voice === 'starting');
  micEl.setAttribute('aria-pressed', String(listening));
  micEl.setAttribute('aria-label', listening ? 'Send what you said' : 'Talk to Harvey');
  micEl.disabled = !state.voiceSupported;
  inputEl.disabled = busy && !listening;
  inputEl.readOnly = listening;
  inputEl.placeholder = PLACEHOLDERS[state.voice] || PLACEHOLDERS.off;
  if (listening) {
    inputEl.value = state.heard || '';
    inputEl.scrollLeft = inputEl.scrollWidth;
  } else if (wasListening) {
    inputEl.value = '';
  }
  updateSend();
  if (atBottom) stackEl.scrollTop = stackEl.scrollHeight;
}

composerEl.addEventListener('submit', event => {
  event.preventDefault();
  if (busy) {
    harvey.stop();
    return;
  }
  if (listening) return;
  const text = inputEl.value.trim();
  if (!text) return;
  harvey.send(text);
  inputEl.value = '';
  updateSend();
});
inputEl.addEventListener('input', updateSend);

cardsEl.addEventListener('click', event => {
  const head = event.target.closest('.card-head');
  if (!head) return;
  const index = Array.prototype.indexOf.call(cardsEl.children, head.parentElement);
  if (!expanded.delete(index)) expanded.add(index);
  render();
});

menuButton.addEventListener('click', () => setMenu(menuEl.hidden));
document.addEventListener('click', event => {
  if (!menuEl.hidden && !menuEl.contains(event.target) && !menuButton.contains(event.target)) setMenu(false);
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.isComposing) return;
  if (!menuEl.hidden) {
    setMenu(false);
    menuButton.focus();
  } else {
    harvey.hide();
  }
});

signInEl.addEventListener('click', () => { setMenu(false); harvey.signIn(); });
document.getElementById('new-chat').addEventListener('click', () => { setMenu(false); harvey.newChat(); });
stopEl.addEventListener('click', () => { setMenu(false); harvey.stop(); });
modelEl.addEventListener('change', () => harvey.setModel(modelEl.value));
speakEl.addEventListener('change', () => harvey.setSpeak(speakEl.checked));
conversationEl.addEventListener('change', () => harvey.setConversation(conversationEl.checked));
micEl.addEventListener('click', () => harvey.listen());
document.getElementById('quit').addEventListener('click', () => harvey.quit());
// The image takes its height only once decoded, after applyState kept the stack at the bottom.
confirmImage.addEventListener('load', () => { stackEl.scrollTop = stackEl.scrollHeight; });
confirmYes.addEventListener('click', () => harvey.confirm(true));
confirmNo.addEventListener('click', () => harvey.confirm(false));
confirmAll.addEventListener('click', () => harvey.confirm('all'));

window.addEventListener('harvey-focus-input', () => {
  inputEl.focus();
});

drawRobot();
harvey.onState(applyState);
harvey.ready();
