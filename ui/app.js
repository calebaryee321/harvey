/* global harvey */

const threadEl = document.getElementById('thread');
const statusEl = document.getElementById('status');
const modelEl = document.getElementById('model');
const speakEl = document.getElementById('speak');
const confirmEl = document.getElementById('confirm');
const confirmText = document.getElementById('confirm-text');
const inputEl = document.getElementById('input');
const sendEl = document.getElementById('send');
const signInEl = document.getElementById('sign-in');

function renderThread(thread) {
  threadEl.replaceChildren();
  for (const item of thread) {
    const row = document.createElement('div');
    row.className = 'item ' + item.kind;
    row.textContent = item.text;
    threadEl.appendChild(row);
  }
  threadEl.scrollTop = threadEl.scrollHeight;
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

function applyState(state) {
  statusEl.textContent = state.status || '';
  renderModels(state.models || [], state.modelId || '');
  renderThread(state.thread || []);
  speakEl.checked = !!state.speak;
  speakEl.disabled = !state.speakSupported;
  signInEl.disabled = state.auth === 'logged-in';
  signInEl.textContent = state.auth === 'logged-in' ? 'Signed in' : 'Sign in to Grok Build';
  sendEl.disabled = !!state.busy;
  inputEl.disabled = !!state.busy;
  if (state.pendingConfirm) {
    confirmEl.classList.remove('hidden');
    confirmText.textContent = state.pendingConfirm;
  } else {
    confirmEl.classList.add('hidden');
    confirmText.textContent = '';
  }
}

document.getElementById('composer').addEventListener('submit', event => {
  event.preventDefault();
  const text = inputEl.value.trim();
  if (!text) return;
  harvey.send(text);
  inputEl.value = '';
});

inputEl.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    document.getElementById('composer').requestSubmit();
  }
});

document.getElementById('stop').addEventListener('click', () => harvey.stop());
document.getElementById('new-chat').addEventListener('click', () => harvey.newChat());
signInEl.addEventListener('click', () => harvey.signIn());
modelEl.addEventListener('change', () => harvey.setModel(modelEl.value));
speakEl.addEventListener('change', () => harvey.setSpeak(speakEl.checked));
document.getElementById('confirm-yes').addEventListener('click', () => harvey.confirm(true));
document.getElementById('confirm-no').addEventListener('click', () => harvey.confirm(false));

harvey.onState(applyState);
harvey.ready();

window.addEventListener('harvey-focus-input', () => {
  inputEl.focus();
});
