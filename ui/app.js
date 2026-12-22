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
const confirmPreview = document.getElementById('confirm-preview');
const confirmWarning = document.getElementById('confirm-warning');
const confirmActions = document.getElementById('confirm-actions');
const confirmImage = document.getElementById('confirm-image');
const confirmPlace = document.getElementById('confirm-place');
const confirmContext = document.getElementById('confirm-context');
const confirmHint = document.getElementById('confirm-hint');
const robotEl = document.getElementById('robot');
const robotSay = document.getElementById('robot-say');
const composerEl = document.getElementById('composer');
const inputEl = document.getElementById('input');
const micEl = document.getElementById('mic');
const sendEl = document.getElementById('send');
const menuButton = document.getElementById('menu-button');
const menuEl = document.getElementById('menu');
const modelEl = document.getElementById('model');
const speakEl = document.getElementById('speak');
const conversationEl = document.getElementById('conversation');
const openAtLoginEl = document.getElementById('open-at-login');
const openAtLoginHint = document.getElementById('open-at-login-hint');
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
// Eye shapes in sprite pixels; the gaze shifts them by up to 2 pixels sideways and 1 up or down, inside the visor.
const ROBOT_EYES = {
  open: { color: 'E', rects: [[9, 10, 2, 3], [19, 10, 2, 3]] },
  blink: { color: 'E', rects: [[9, 12, 2, 1], [19, 12, 2, 1]] },
  sleepy: { color: 'E', rects: [[8, 11, 1, 1], [12, 11, 1, 1], [9, 12, 3, 1], [17, 11, 1, 1], [21, 11, 1, 1], [18, 12, 3, 1]] },
  happy: { color: 'E', rects: [[8, 12, 1, 1], [12, 12, 1, 1], [9, 11, 3, 1], [17, 12, 1, 1], [21, 12, 1, 1], [18, 11, 3, 1]] },
  sad: { color: 'E', rects: [[8, 13, 1, 1], [9, 12, 2, 1], [19, 12, 2, 1], [21, 13, 1, 1]] },
  alert: { color: 'A', rects: [[9, 9, 3, 4], [18, 9, 3, 4]] },
  listening: { color: 'G', rects: [[8, 11, 1, 2], [10, 10, 1, 4], [12, 11, 1, 2], [17, 11, 1, 2], [19, 10, 1, 4], [21, 11, 1, 2]] }
};
const ROBOT_SPARKLE = [[1, 2, 3, 1], [2, 1, 1, 3], [26, 3, 3, 1], [27, 2, 1, 3]];
const ROBOT_LINES = ['Hi!', 'Need something?', 'Ready when you are.', 'Beep boop.', 'What’s next?'];
const SLEEP_MS = 30000;
const PLACEHOLDERS = { off: 'Ask Harvey…', starting: 'Starting microphone…', listening: 'Listening…' };

let latest = null;
let busy = false;
let listening = false;
const expanded = new Set();
let robotState = 'idle';
let robotMood = '';
let moodTimer;
let asleep = false;
let sleepTimer;
let blinking = false;
let gaze = [0, 0];

function svg(tag, attrs) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, String(value));
  return el;
}

function drawRects(parent, rects) {
  for (const [x, y, width, height] of rects) parent.appendChild(svg('rect', { x, y, width, height }));
}

const gazeEl = svg('g', {});
const eyesEl = gazeEl.appendChild(svg('g', {}));

function drawRobot() {
  ROBOT_SPRITE.forEach((row, y) => {
    for (let x = 0; x < row.length;) {
      let end = x + 1;
      while (row[end] === row[x]) end++;
      if (row[x] !== '.') {
        const rect = robotEl.appendChild(svg('rect', { x, y, width: end - x, height: 1, fill: ROBOT_COLORS[row[x]] }));
        if (row[x] === 'V') rect.classList.add('visor');
      }
      x = end;
    }
  });
  drawRects(robotEl.appendChild(svg('g', { class: 'sparkle', fill: ROBOT_COLORS.A })), ROBOT_SPARKLE);
  robotEl.appendChild(gazeEl);
}

function renderEyes() {
  const name = robotState === 'working' ? 'open'
    : robotState !== 'idle' ? robotState
    : robotMood || (asleep ? 'sleepy' : blinking ? 'blink' : 'open');
  const className = 'eyes eyes-' + name;
  if (eyesEl.getAttribute('class') !== className) {
    eyesEl.setAttribute('class', className);
    eyesEl.setAttribute('fill', ROBOT_COLORS[ROBOT_EYES[name].color]);
    eyesEl.replaceChildren();
    drawRects(eyesEl, ROBOT_EYES[name].rects);
  }
  const [dx, dy] = (robotState === 'idle' || robotState === 'alert') && !asleep ? gaze : [0, 0];
  gazeEl.setAttribute('transform', `translate(${dx} ${dy})`);
}

function look(dx, dy) {
  if (dx === gaze[0] && dy === gaze[1]) return;
  gaze = [dx, dy];
  renderEyes();
}

function wake() {
  clearTimeout(sleepTimer);
  sleepTimer = setTimeout(() => {
    asleep = true;
    renderEyes();
  }, SLEEP_MS);
  if (asleep) {
    asleep = false;
    renderEyes();
  }
}

function scheduleBlink() {
  setTimeout(() => {
    blinking = true;
    renderEyes();
    setTimeout(() => {
      blinking = false;
      renderEyes();
      scheduleBlink();
    }, 140);
  }, 2500 + Math.random() * 4000);
}

function react(mood, ms) {
  clearTimeout(moodTimer);
  robotMood = mood;
  renderEyes();
  moodTimer = setTimeout(() => {
    robotMood = '';
    renderEyes();
  }, ms);
}

/** One-shot motion from style.css; re-setting the attribute restarts it. */
function play(motion) {
  robotEl.removeAttribute('data-play');
  void robotEl.getBoundingClientRect();
  robotEl.dataset.play = motion;
}

function say(text) {
  robotSay.hidden = true;
  void robotSay.offsetWidth;
  robotSay.textContent = text;
  robotSay.hidden = false;
}

/** `ended` is 'done' or 'failed' when a task has just finished. */
function setRobotState(next, ended) {
  if (next !== robotState) {
    if (next === 'alert') play('shake');
    robotState = next;
    robotEl.dataset.state = next;
    wake();
  }
  if (ended === 'failed') react('sad', 1800);
  if (ended === 'done') {
    react('happy', 1200);
    play('cheer');
  }
  renderEyes();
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

/** Bind clicks to the displayed card, even if another request arrives between mouse down and up. */
function decisionButton(id, label, answer) {
  const button = document.createElement('button');
  button.type = 'button';
  button.id = answer ? 'confirm-yes' : 'confirm-no';
  button.textContent = label;
  button.addEventListener('click', event => {
    if (!event.isTrusted || event.detail > 1) return;
    for (const action of confirmActions.children) action.disabled = true;
    harvey.confirm(id, answer);
  });
  return button;
}

/** The image is a PNG data URL made by the main process; the CSP allows no other image source. */
function renderConfirm(request) {
  const { id, message = '', place = '', context = '', image = '', command, sharePreview } = request || {};
  const sharing = sharePreview !== undefined;
  confirmEl.hidden = !request;
  setText(confirmHeading, sharing ? 'Share this output with Grok Build?' : command ? 'Run this terminal command?' : 'Confirm');
  setText(confirmText, sharing ? 'Review the text below before sharing.' : message);
  setDetail(confirmCommand, command ? command.text : '');
  setText(confirmPreview, sharePreview ?? '');
  confirmPreview.hidden = !sharing;
  confirmEl.scrollTop = confirmCommand.scrollTop = confirmPreview.scrollTop = 0;
  const warning = !command ? ''
    : command.risky ? 'This command can change or delete things on your Mac.'
    : command.credentials ? 'This command may read passwords or keys.'
    : '';
  setDetail(confirmWarning, warning);
  confirmActions.replaceChildren();
  if (id) {
    confirmActions.append(
      decisionButton(id, sharing ? 'Share' : command ? 'Allow' : 'Confirm', true),
      decisionButton(id, sharing ? 'Decline' : command ? 'Deny' : 'Cancel', false)
    );
  }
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
  const wasBusy = busy;
  const previousApproval = latest?.pendingConfirm?.id;
  // Measured before anything changes: the confirmation card and its hint shrink the stack too.
  const atBottom = stackEl.scrollHeight - stackEl.scrollTop - stackEl.clientHeight < 24;
  latest = state;
  busy = !!state.busy;
  listening = state.voice === 'starting' || state.voice === 'listening';
  // Cues that invite speech wait until the helper reports real sound.
  const hearing = state.voice === 'listening';
  render();
  if (state.pendingConfirm?.id !== previousApproval) renderConfirm(state.pendingConfirm);
  confirmHint.hidden = !(hearing && state.pendingConfirm);
  setText(confirmHint, 'Listening… say cancel, or click a button.');
  // Stop and failures end the turn with an error item, which is what marks a card as failed.
  const last = (state.thread || []).at(-1);
  const ended = wasBusy && !busy && last ? (last.kind === 'error' ? 'failed' : 'done') : '';
  setRobotState(hearing ? 'listening' : state.pendingConfirm ? 'alert' : busy ? 'working' : 'idle', ended);
  renderModels(state.models || [], state.modelId || '');
  speakEl.checked = !!state.speak;
  speakEl.disabled = !state.speakSupported;
  conversationEl.checked = !!state.conversation;
  conversationEl.disabled = !state.voiceSupported;
  openAtLoginEl.checked = !!state.openAtLogin;
  openAtLoginEl.disabled = !state.loginItemAvailable;
  openAtLoginHint.hidden = !!state.loginItemAvailable;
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
openAtLoginEl.addEventListener('change', () => harvey.setOpenAtLogin(openAtLoginEl.checked));
micEl.addEventListener('click', () => harvey.listen());
document.getElementById('quit').addEventListener('click', () => harvey.quit());
// The image takes its height only once decoded, after applyState kept the stack at the bottom.
confirmImage.addEventListener('load', () => { stackEl.scrollTop = stackEl.scrollHeight; });

window.addEventListener('harvey-focus-input', () => {
  inputEl.focus();
});

document.addEventListener('mousemove', event => {
  wake();
  const box = robotEl.getBoundingClientRect();
  const step = (distance, max) => Math.max(-max, Math.min(max, Math.round(distance / 50)));
  look(step(event.clientX - box.left - box.width / 2, 2), step(event.clientY - box.top - box.height * 0.45, 1));
});
window.addEventListener('mouseout', event => {
  if (!event.relatedTarget) look(0, 0);
});
document.addEventListener('keydown', wake);
inputEl.addEventListener('input', () => look(2, 1));
// Decorative: clicking it keeps focus in the input.
robotEl.addEventListener('mousedown', event => event.preventDefault());
robotEl.addEventListener('mouseenter', () => play('hop'));
robotEl.addEventListener('click', () => {
  play('bounce');
  react('happy', 900);
  say(ROBOT_LINES[Math.floor(Math.random() * ROBOT_LINES.length)]);
});
robotSay.addEventListener('animationend', () => { robotSay.hidden = true; });

drawRobot();
renderEyes();
wake();
scheduleBlink();
harvey.onState(applyState);
harvey.ready();
