// App shell: WebSocket, routing, lesson pane + bridge, settings, usage meter.
import { ChatView } from '/app/chat.js';
import { renderDashboard } from '/app/dashboard.js';

const $ = (id) => document.getElementById(id);
const state = { lessons: [], progress: null, settings: {}, workspaceName: '', skillFound: true, rateLimit: null };
let ws = null;
let wsReady = false;
let outbox = [];
let route = { name: 'home' };
let paneLesson = null; // lesson currently in the iframe
let pendingSection = null;
let autoSendOnLoad = null;

// ---------- socket ----------
function send(msg) {
  if (wsReady) ws.send(JSON.stringify(msg));
  else outbox.push(msg);
}

function connect(delay = 0) {
  setTimeout(() => {
    ws = new WebSocket(`ws://${location.host}/socket`);
    ws.onopen = () => {
      wsReady = true;
      $('conn').className = 'conn ok';
      $('conn').title = 'Connected';
      const queued = outbox;
      outbox = [];
      if (chat.chatId) send({ type: 'open_chat', chatId: chat.chatId });
      queued.filter((m) => m.type !== 'open_chat').forEach(send);
    };
    ws.onclose = () => {
      wsReady = false;
      $('conn').className = 'conn';
      $('conn').title = 'Disconnected — retrying';
      connect(Math.min(5000, (delay || 500) * 2));
    };
    ws.onmessage = (e) => onMessage(JSON.parse(e.data));
  }, delay);
}

function onMessage(m) {
  switch (m.type) {
    case 'state':
      Object.assign(state, m);
      $('workspaceName').textContent = m.workspaceName;
      document.title = `Tutor · ${m.workspaceName}`;
      renderUsage(m.rateLimit);
      applyRoute();
      break;
    case 'lessons':
      state.lessons = m.lessons;
      state.progress = m.progress;
      if (route.name !== 'lesson') renderLeft();
      break;
    case 'progress':
      state.progress = m.progress;
      if (route.name !== 'lesson') renderLeft();
      break;
    case 'settings':
      state.settings = m.settings;
      break;
    case 'history':
      if (m.chatId !== chat.chatId) break;
      chat.load(m.entries, m.status);
      if (autoSendOnLoad && autoSendOnLoad.chatId === m.chatId) {
        if (!m.entries.length) chat.sendText(autoSendOnLoad.text, autoSendOnLoad.display);
        autoSendOnLoad = null;
      }
      break;
    case 'chat_event':
      if (m.chatId === chat.chatId) chat.handle(m.ev);
      break;
    case 'lesson_state':
      if (m.lessonId === paneLesson) postToLesson({ cmd: 'restore', answers: m.answers });
      break;
    case 'show_section':
      if (m.chatId === chat.chatId) showSection(m.lessonId, m.sectionId);
      break;
    case 'rate_limit':
      renderUsage(m.info);
      break;
    case 'error':
      if (m.chatId === chat.chatId) chat.renderEntry({ t: 'error', text: m.message });
      break;
    default:
      break;
  }
}

// ---------- chat ----------
const chat = new ChatView({ send, onShowSection: (lessonId, sectionId) => showSection(lessonId, sectionId) });

// ---------- routing ----------
function parseHash() {
  const h = decodeURIComponent(location.hash.replace(/^#\/?/, ''));
  if (h.startsWith('lesson/')) return { name: 'lesson', id: h.slice(7) };
  if (h === 'review') return { name: 'review' };
  if (h === 'author') return { name: 'author' };
  return { name: 'home' };
}

function lessonById(id) {
  return state.lessons.find((l) => l.id === id);
}

function setCrumbs(parts) {
  $('crumbs').innerHTML = '';
  parts.forEach((p) => {
    const sep = document.createElement('span');
    sep.className = 'sep';
    sep.textContent = '/';
    const s = document.createElement('span');
    s.textContent = p;
    $('crumbs').append(sep, s);
  });
}

function applyRoute() {
  const prev = route;
  route = parseHash();
  let chatId, title, sub, kind;
  if (route.name === 'lesson') {
    const l = lessonById(route.id);
    if (!l) {
      if (state.lessons.length) location.hash = '#/';
      return;
    }
    loadLessonInPane(l.id);
    chatId = l.id;
    title = 'Tutor';
    sub = l.title;
    kind = 'lesson';
    setCrumbs([l.title]);
  } else {
    paneLesson = null;
    renderLeft();
    if (route.name === 'review') { chatId = '_review'; title = 'Review session'; sub = 'Spaced repetition'; kind = 'review'; setCrumbs(['Review']); }
    else if (route.name === 'author') { chatId = '_author'; title = 'Lesson author'; sub = 'Writing your next lesson'; kind = 'author'; setCrumbs(['New lesson']); }
    else { chatId = '_general'; title = 'Tutor'; sub = 'General'; kind = 'general'; setCrumbs([]); }
  }
  if (chat.chatId === chatId && prev.name === route.name) return;
  $('chatSub').dataset.base = sub;
  chat.open(chatId, { title, sub, kind });
}

function renderLeft() {
  $('lessonFrame').hidden = true;
  const dash = $('dashboard');
  dash.hidden = false;
  renderDashboard(dash, state, {
    startReview() {
      autoSendOnLoad = { chatId: '_review', text: 'Start my review session: quiz me on what is due.', display: 'Start review' };
      location.hash = '#/review';
    },
    authorNext(topic) {
      location.hash = '#/author';
      send({ type: 'author_next', request: topic });
    },
  });
}

function loadLessonInPane(id) {
  const l = lessonById(id);
  if (!l) return;
  $('dashboard').hidden = true;
  const frame = $('lessonFrame');
  frame.hidden = false;
  if (paneLesson === id) return;
  paneLesson = id;
  frame.src = `/ws/lessons/${encodeURIComponent(l.file)}`;
}

function postToLesson(msg) {
  const frame = $('lessonFrame');
  frame.contentWindow?.postMessage({ source: 'tutor-app', ...msg }, location.origin);
}

function showSection(lessonId, sectionId) {
  if (paneLesson !== lessonId) {
    pendingSection = { lessonId, sectionId };
    loadLessonInPane(lessonId);
  } else {
    postToLesson({ cmd: 'show_section', sectionId });
  }
}

// Messages from the lesson iframe (widgets.js bridge).
window.addEventListener('message', (e) => {
  const frame = $('lessonFrame');
  if (e.source !== frame.contentWindow || e.origin !== location.origin) return;
  const m = e.data || {};
  if (m.source !== 'tutor-lesson') return;
  if (m.type === 'ready') {
    postToLesson({ cmd: 'theme', theme: themeAttr() });
    send({ type: 'lesson_state', lessonId: m.lessonId });
    if (pendingSection && pendingSection.lessonId === m.lessonId) {
      postToLesson({ cmd: 'show_section', sectionId: pendingSection.sectionId });
      pendingSection = null;
    }
  } else if (m.type === 'event' && chat.chatId) {
    send({ type: 'event', chatId: chat.chatId, event: m.event });
  } else if (m.type === 'ask') {
    chat.setQuote({ text: m.text, lessonId: m.lessonId, sectionId: m.sectionId });
  }
});

window.addEventListener('hashchange', applyRoute);

// ---------- usage meter ----------
function renderUsage(info) {
  const el = $('usage');
  if (!info) return;
  state.rateLimit = info;
  const w = info.unifiedWindows || {};
  const part = (label, win) => {
    if (!win || typeof win.utilization !== 'number') return '';
    const pct = Math.round(win.utilization * 100);
    const color = pct >= 90 ? 'var(--tw-bad)' : pct >= 70 ? '#d99a00' : 'var(--tw-good)';
    return `<span title="${label} usage window${win.resetsAt ? ', resets ' + new Date(win.resetsAt * 1000).toLocaleString() : ''}">${label} ${pct}%<span class="meter"><i style="width:${pct}%;background:${color}"></i></span></span>`;
  };
  const limited = info.status && info.status !== 'allowed' && info.status !== 'allowed_warning';
  el.classList.toggle('limited', !!limited);
  el.innerHTML = limited
    ? `Usage limit reached${info.resetsAt ? ' · resets ' + new Date(info.resetsAt * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}`
    : part('5h', w.five_hour) + part('week', w.seven_day);
  el.hidden = !el.innerHTML;
  const banner = $('banner');
  banner.hidden = !limited;
  if (limited) banner.textContent = `You've hit your Claude plan's usage limit${info.resetsAt ? ` — it resets ${new Date(info.resetsAt * 1000).toLocaleString()}` : ''}. Lessons still work; the tutor will answer again after the reset.`;
}

// ---------- theme (auto follows the OS; saved per browser) ----------
const THEMES = ['auto', 'light', 'dark'];
const THEME_ICON = { auto: '◐', light: '☀', dark: '☾' };
function savedTheme() {
  try { return THEMES.includes(localStorage.getItem('tutor.theme')) ? localStorage.getItem('tutor.theme') : 'auto'; } catch { return 'auto'; }
}
function themeAttr() {
  const t = savedTheme();
  return t === 'auto' ? '' : t;
}
function applyTheme(t) {
  try { localStorage.setItem('tutor.theme', t); } catch {}
  window.TutorWidgets.setTheme(t === 'auto' ? '' : t);
  const b = $('themeBtn');
  b.textContent = THEME_ICON[t];
  b.title = `Theme: ${t}${t === 'auto' ? ' (follows your OS)' : ''}. Click to change.`;
  postToLesson({ cmd: 'theme', theme: t === 'auto' ? '' : t });
}
$('themeBtn').addEventListener('click', () => {
  const t = savedTheme();
  applyTheme(THEMES[(THEMES.indexOf(t) + 1) % THEMES.length]);
});
applyTheme(savedTheme());

// ---------- settings ----------
$('settingsBtn').addEventListener('click', () => {
  const f = $('settingsForm');
  f.model.value = state.settings.model || 'sonnet';
  f.authorModel.value = state.settings.authorModel || '';
  f.effort.value = state.settings.effort || '';
  f.autoReact.checked = state.settings.autoReact !== false;
  $('settings').showModal();
});
$('settings').addEventListener('close', () => {
  if ($('settings').returnValue !== 'save') return;
  const f = $('settingsForm');
  send({ type: 'settings', settings: { model: f.model.value, authorModel: f.authorModel.value, effort: f.effort.value, autoReact: f.autoReact.checked } });
});

// ---------- chat side (right by default; saved per browser) ----------
function chatSide() {
  return document.documentElement.dataset.chatSide === 'left' ? 'left' : 'right';
}
function applyChatSide(side) {
  if (side === 'left') document.documentElement.dataset.chatSide = 'left';
  else delete document.documentElement.dataset.chatSide;
  try { localStorage.setItem('tutor.chatSide', side); } catch {}
  $('sideBtn').title = `Chat is on the ${side}. Click to move it to the ${side === 'left' ? 'right' : 'left'}.`;
}
$('sideBtn').addEventListener('click', () => applyChatSide(chatSide() === 'left' ? 'right' : 'left'));
applyChatSide(chatSide());

// ---------- divider ----------
(() => {
  const div = $('divider');
  const split = $('split');
  // Side by side resizes the lesson's width, stacked its height; each is saved separately.
  const sizes = { '--left-w': 'tutor.leftWidth', '--left-h': 'tutor.leftHeight' };
  const stacked = () => getComputedStyle(split).flexDirection === 'column';
  try {
    for (const [prop, key] of Object.entries(sizes)) {
      const saved = localStorage.getItem(key);
      if (saved) document.documentElement.style.setProperty(prop, saved);
    }
  } catch {}
  div.addEventListener('pointerdown', (e) => {
    div.setPointerCapture(e.pointerId);
    div.classList.add('drag');
    split.classList.add('dragging');
  });
  div.addEventListener('pointermove', (e) => {
    if (!div.classList.contains('drag')) return;
    const r = split.getBoundingClientRect();
    // Both sizes are the lesson pane's, wherever it sits.
    const column = stacked();
    const x = chatSide() === 'left' ? r.right - e.clientX : e.clientX - r.left;
    const share = column ? (e.clientY - r.top) / r.height : x / r.width;
    const pct = Math.max(25, Math.min(80, share * 100));
    document.documentElement.style.setProperty(column ? '--left-h' : '--left-w', pct.toFixed(1) + '%');
  });
  const end = () => {
    if (!div.classList.contains('drag')) return;
    div.classList.remove('drag');
    split.classList.remove('dragging');
    const prop = stacked() ? '--left-h' : '--left-w';
    try { localStorage.setItem(sizes[prop], getComputedStyle(document.documentElement).getPropertyValue(prop).trim()); } catch {}
  };
  div.addEventListener('pointerup', end);
  div.addEventListener('pointercancel', end);
})();

connect();
