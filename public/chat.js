// Chat pane: streaming markdown, inline widgets, quick actions, Stop, quote-to-ask.
import { marked } from '/vendor/marked.esm.js';

marked.setOptions({ gfm: true, breaks: false });

const TOOL_LABELS = {
  Read: 'Reading a file…',
  Write: 'Writing a file…',
  Edit: 'Editing a file…',
  Glob: 'Looking through files…',
  Grep: 'Searching files…',
  WebSearch: 'Searching the web…',
  WebFetch: 'Reading a web page…',
  mcp__tutor__show_widget: 'Preparing an exercise…',
  mcp__tutor__show_section: 'Opening a lesson section…',
  mcp__tutor__record_evidence: 'Saving your progress…',
  mcp__tutor__set_mastery: 'Saving your progress…',
  mcp__tutor__schedule_review: 'Scheduling a review…',
  mcp__tutor__get_progress: 'Checking your progress…',
};

const QUICK = {
  lesson: [
    ['Teach me this', 'Teach me this lesson step by step. Start with the first section, keep each chunk small, and check my understanding before moving on.'],
    ['Quiz me', 'Quiz me on this lesson with a retrieval question (use a widget). One question at a time.'],
    ['Explain differently', 'I did not quite get your last explanation. Explain it differently: use an analogy or a diagram.'],
    ['Give me a challenge', 'Give me a hands-on challenge for this lesson that I can submit for grading.'],
    ['Review due items', 'Run a quick spaced-repetition review of my objectives that are due (interleave them).'],
  ],
  general: [
    ['What should I learn next?', 'Based on my mission, learning records and progress, what should I learn next, and why?'],
    ['Review due items', 'Run a quick spaced-repetition review of my objectives that are due (interleave them).'],
    ['How am I doing?', 'Summarise my progress: what I have mastered, what is shaky, and what is due.'],
  ],
  review: [
    ['Next question', 'Next review question, please.'],
    ['I am done for today', 'Let us stop the review here. Record what you have seen and tell me when my next reviews are due.'],
  ],
  author: [
    ['Make it shorter', 'Keep the lesson shorter: one tangible win, fewer sections.'],
    ['More hands-on', 'Make it more hands-on: add a terminal simulation or a challenge.'],
  ],
};

function md(text) {
  return window.DOMPurify.sanitize(marked.parse(text || ''), { ADD_ATTR: ['target'] });
}

function enhance(el) {
  el.querySelectorAll('a[href^="http"]').forEach((a) => { a.target = '_blank'; a.rel = 'noopener noreferrer'; });
  el.querySelectorAll('pre > code').forEach((code) => {
    const lang = (code.className.match(/language-([\w-]+)/) || [])[1];
    if (lang === 'mermaid') {
      const d = window.TutorWidgets.create('diagram', { mermaid: code.textContent });
      code.parentElement.replaceWith(d);
    } else if (window.hljs) {
      try {
        if (lang && window.hljs.getLanguage(lang)) code.innerHTML = window.hljs.highlight(code.textContent, { language: lang, ignoreIllegals: true }).value;
        else window.hljs.highlightElement(code);
        code.classList.add('hljs');
      } catch {}
    }
  });
}

export class ChatView {
  constructor({ send, onShowSection }) {
    this.send = send;
    this.onShowSection = onShowSection;
    this.chatId = null;
    this.kind = 'general';
    this.busy = false;
    this.live = null;
    this.widgets = new Map();
    this.quote = null;
    this.$ = (id) => document.getElementById(id);
    this.messages = this.$('messages');
    this.input = this.$('input');
    this.activity = this.$('activity');
    this.activityText = this.$('activityText');
    this.#bind();
  }

  #bind() {
    const form = this.$('composer');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      this.submit();
    });
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        this.submit();
      }
    });
    this.input.addEventListener('input', () => this.#autosize());
    this.$('stopBtn').addEventListener('click', () => this.send({ type: 'stop', chatId: this.chatId }));
    const reset = this.$('resetChat');
    reset.addEventListener('click', () => {
      if (!reset.classList.contains('confirm')) {
        reset.classList.add('confirm');
        reset.textContent = 'Archive & restart?';
        setTimeout(() => { reset.classList.remove('confirm'); reset.textContent = 'New chat'; }, 3500);
        return;
      }
      reset.classList.remove('confirm');
      reset.textContent = 'New chat';
      this.send({ type: 'reset_chat', chatId: this.chatId });
    });
  }

  #autosize() {
    this.input.style.height = 'auto';
    this.input.style.height = Math.min(this.input.scrollHeight, 192) + 'px';
  }

  open(chatId, { title, sub, kind }) {
    this.chatId = chatId;
    this.kind = kind;
    this.$('chatTitle').textContent = title;
    this.$('chatSub').textContent = sub || '';
    this.messages.innerHTML = '<div class="welcome">Loading conversation…</div>';
    this.live = null;
    this.widgets.clear();
    this.setBusy(false);
    this.clearQuote();
    this.#renderQuick();
    this.send({ type: 'open_chat', chatId });
  }

  #renderQuick() {
    const q = this.$('quick');
    q.innerHTML = '';
    for (const [label, text] of QUICK[this.kind] || []) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.addEventListener('click', () => this.sendText(text, label));
      q.append(b);
    }
  }

  load(entries, status) {
    this.messages.innerHTML = '';
    this.live = null;
    this.widgets.clear();
    const answers = [];
    for (const e of entries) {
      if (e.t === 'widget_answer') answers.push(e);
      else this.renderEntry(e, true);
    }
    for (const a of answers) this.widgets.get(a.id)?.restore?.(a.event);
    if (!entries.length) this.#welcome();
    this.setBusy(!!status?.busy);
    this.#scroll(true);
  }

  #welcome() {
    const w = document.createElement('div');
    w.className = 'welcome';
    const intro = {
      lesson: '<strong>Your tutor is on call.</strong> Work through the lesson and answer its questions: when you get one wrong, I step in to explain that idea and check it with a question or two, then hand you back to the lesson. Ask me anything, or select lesson text and click <em>Ask about this</em>. Prefer a guided walkthrough? Click <em>Teach me this</em>.',
      general: '<strong>Hi!</strong> Pick a lesson from the dashboard, or ask what to learn next.',
      review: '<strong>Review session.</strong> Your tutor will quiz you on what is due. Say “start” when ready.',
      author: '<strong>Lesson authoring.</strong> The tutor is researching and writing your next lesson. It will appear in the dashboard automatically.',
    }[this.kind];
    w.innerHTML = intro || '';
    this.messages.append(w);
  }

  // ---------- sending ----------
  submit() {
    let text = this.input.value.trim();
    if (!text && !this.quote) return;
    let display = text;
    if (this.quote) {
      const q = this.quote;
      if (!text) text = 'Can you explain this part?';
      const quoted = q.text.split('\n').map((l) => `> ${l}`).join('\n');
      display = `${quoted}\n\n${text}`;
      text = `[The learner selected this excerpt from lesson ${q.lessonId}${q.sectionId ? `, section #${q.sectionId}` : ''}]\n${quoted}\n\n${text}`;
      this.clearQuote();
    }
    this.input.value = '';
    this.#autosize();
    this.send({ type: 'send', chatId: this.chatId, text, display });
  }

  sendText(text, display) {
    this.send({ type: 'send', chatId: this.chatId, text, display: display || text });
  }

  setQuote(q) {
    this.quote = q;
    const chip = this.$('quoteChip');
    chip.innerHTML = '';
    const qq = document.createElement('q');
    qq.textContent = q.text.length > 400 ? q.text.slice(0, 400) + '…' : q.text;
    const x = document.createElement('button');
    x.type = 'button';
    x.textContent = '✕';
    x.title = 'Remove excerpt';
    x.addEventListener('click', () => this.clearQuote());
    chip.append(qq, x);
    chip.hidden = false;
    this.input.placeholder = 'What do you want to know about this excerpt? (Enter sends)';
    this.input.focus();
  }

  clearQuote() {
    this.quote = null;
    this.$('quoteChip').hidden = true;
    this.input.placeholder = 'Ask your tutor anything…  (Enter to send, Shift+Enter for a new line)';
  }

  // ---------- incoming ----------
  handle(ev) {
    switch (ev.kind) {
      case 'entry':
        this.messages.querySelector('.welcome')?.remove();
        this.renderEntry(ev.entry);
        break;
      case 'busy':
        this.setBusy(ev.busy);
        break;
      case 'thinking':
        this.#activity('Thinking…');
        break;
      case 'tool_start':
        this.#finalizeLive();
        this.#activity(TOOL_LABELS[ev.name] || `Using ${ev.name.replace(/^mcp__\w+__/, '')}…`);
        break;
      case 'text_start':
        this.messages.querySelector('.welcome')?.remove();
        this.#finalizeLive();
        this.#startLive();
        break;
      case 'delta':
        if (!this.live) this.#startLive();
        this.live.text += ev.text;
        this.#scheduleLiveRender();
        break;
      case 'assistant_text':
        if (!this.live) this.#startLive();
        this.live.text = ev.text;
        this.#finalizeLive();
        break;
      case 'init':
        this.$('chatSub').textContent = `${this.$('chatSub').dataset.base || ''}${ev.model ? ` · ${ev.model}` : ''}${ev.apiKeySource && ev.apiKeySource !== 'none' ? ` · ⚠ auth: ${ev.apiKeySource}` : ''}`;
        break;
      case 'result':
        this.#finalizeLive();
        break;
      default:
        break;
    }
  }

  #startLive() {
    const el = document.createElement('div');
    el.className = 'msg assistant streaming';
    this.messages.append(el);
    this.live = { el, text: '', pending: false };
    this.activity.hidden = true;
  }

  #scheduleLiveRender() {
    const live = this.live;
    if (live.pending) return;
    live.pending = true;
    requestAnimationFrame(() => {
      live.pending = false;
      live.el.innerHTML = md(live.text);
      this.#scroll();
    });
  }

  #finalizeLive() {
    const live = this.live;
    if (!live) return;
    this.live = null;
    live.el.classList.remove('streaming');
    if (!live.text.trim()) {
      live.el.remove();
      return;
    }
    live.el.innerHTML = md(live.text);
    enhance(live.el);
    this.#scroll();
    if (this.busy) this.#activity('Thinking…');
  }

  #activity(text) {
    if (!this.busy) return;
    this.activityText.textContent = text;
    this.activity.hidden = !!this.live;
  }

  setBusy(b) {
    this.busy = b;
    this.$('stopBtn').hidden = !b;
    if (b) {
      if (!this.live) {
        this.activityText.textContent = 'Thinking…';
        this.activity.hidden = false;
      }
    } else {
      this.activity.hidden = true;
      this.#finalizeLive();
    }
  }

  renderEntry(e, replay = false) {
    let el;
    switch (e.t) {
      case 'user': {
        el = document.createElement('div');
        el.className = 'msg user';
        const m = (e.text || '').match(/^((?:> .*\n?)+)\n*([\s\S]*)$/);
        if (m) {
          const bq = document.createElement('blockquote');
          bq.textContent = m[1].replace(/^> /gm, '').trim();
          el.append(bq, document.createTextNode(m[2]));
        } else el.textContent = e.text;
        break;
      }
      case 'assistant':
        el = document.createElement('div');
        el.className = 'msg assistant';
        el.innerHTML = md(e.text);
        enhance(el);
        break;
      case 'widget': {
        el = document.createElement('div');
        el.className = 'msg widget';
        try {
          const w = window.TutorWidgets.create(e.widgetType, e.spec, e.id);
          w.addEventListener('tutor-event', (ev) => {
            ev.stopPropagation();
            this.send({ type: 'event', chatId: this.chatId, event: { ...ev.detail, id: e.id, source: 'chat' } });
          });
          this.widgets.set(e.id, w);
          el.append(w);
        } catch (err) {
          el.className = 'msg error';
          el.textContent = `Could not show ${e.widgetType} widget: ${err.message}`;
        }
        break;
      }
      case 'tool':
        el = chip(e.summary, 'tool');
        break;
      case 'event': {
        const cls = e.isCorrect === true ? 'good' : e.isCorrect === false ? 'bad' : '';
        el = chip(`${e.isCorrect === true ? '✓ ' : e.isCorrect === false ? '✗ ' : ''}${e.text}`, cls);
        el.title = e.text;
        break;
      }
      case 'progress':
        el = chip(`★ ${e.text}`, 'progress');
        break;
      case 'section':
        el = chip(`↳ Showing “${e.title || e.sectionId}”`, 'tool', true);
        el.addEventListener('click', () => this.onShowSection(e.lessonId, e.sectionId));
        break;
      case 'notice':
        el = document.createElement('div');
        el.className = 'msg notice';
        el.textContent = e.text;
        break;
      case 'error':
        el = document.createElement('div');
        el.className = 'msg error';
        el.textContent = e.text;
        break;
      default:
        return;
    }
    // Keep a streaming bubble at the bottom.
    if (this.live && !replay) this.messages.insertBefore(el, this.live.el);
    else this.messages.append(el);
    if (!replay) this.#scroll();
  }

  #scroll(force) {
    const m = this.messages;
    const near = m.scrollHeight - m.scrollTop - m.clientHeight < 160;
    if (force || near) m.scrollTop = m.scrollHeight;
  }
}

function chip(text, cls = '', button = false) {
  const el = document.createElement(button ? 'button' : 'div');
  if (button) el.type = 'button';
  el.className = `chip ${cls}`.trim();
  el.textContent = text;
  return el;
}
