const gate = document.getElementById('disclaimer');
const chat = document.getElementById('chat-page');
const form = document.getElementById('disclaimer-form');
const submit = document.getElementById('disclaimer-submit');
const error = document.getElementById('disclaimer-error');
const boxes = [...form.querySelectorAll('input[type="checkbox"]')];

export let chatAccess = '';
let submitting = false;

function updateSubmit() {
  submit.disabled = submitting || boxes.some((box) => !box.checked);
}

export function showDisclaimer() {
  chatAccess = '';
  chat.hidden = true;
  gate.hidden = false;
  document.body.classList.add('disclaimer-visible');
  form.reset();
  error.hidden = true;
  updateSubmit();
  document.getElementById('disclaimer-title').focus();
}

document.body.classList.add('disclaimer-visible');
form.reset();
updateSubmit();
window.addEventListener('pageshow', (event) => {
  if (event.persisted) showDisclaimer();
});
form.addEventListener('change', updateSubmit);
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (submitting || boxes.some((box) => !box.checked)) return;
  submitting = true;
  updateSubmit();
  error.hidden = true;
  try {
    const response = await fetch('/api/acknowledge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ acknowledgments: boxes.map((box) => box.value) }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error('Could not enter');
    const { access } = await response.json();
    if (typeof access !== 'string' || !access) throw new Error('Missing access');
    chatAccess = access;
    gate.hidden = true;
    chat.hidden = false;
    document.body.classList.remove('disclaimer-visible');
    history.replaceState(null, '', '/');
    await import('./chat.js');
    document.dispatchEvent(new Event('adya-chat-entered'));
    document.getElementById('chat-title').focus();
  } catch {
    chatAccess = '';
    chat.hidden = true;
    gate.hidden = false;
    document.body.classList.add('disclaimer-visible');
    error.textContent = 'Couldn’t open the chat. Please try again.';
    error.hidden = false;
  } finally {
    submitting = false;
    updateSubmit();
  }
});
