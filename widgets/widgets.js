/* Tutor widget library: Web Components shared by lessons and the tutor chat.
 * Classic script (not a module) so lessons also work when opened from file://.
 * Every widget reads its config from `el.spec = {...}` or a child
 * <script type="application/json">{...}</script>, and reports interactions as a bubbling
 * `tutor-event` CustomEvent. Inside the tutor app those events reach the teacher agent;
 * standalone they are ignored.
 * Widgets: t-quiz t-before-after t-flow t-diagram t-reveal t-order t-fill t-terminal t-annotate t-challenge
 */
(function () {
  'use strict';
  if (window.TutorWidgets) return;

  var SCRIPT_SRC = (document.currentScript && document.currentScript.src) || '';
  var BASE = SCRIPT_SRC ? new URL('.', SCRIPT_SRC).href : '';
  var EMBEDDED = (function () { try { return window.parent !== window; } catch (e) { return true; } })();
  function inApp() { return EMBEDDED || !!window.TUTOR_APP; }

  // ---------- helpers ----------
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        var v = attrs[k];
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'html') el.innerHTML = safeHTML(v);
        else if (k === 'text') el.textContent = v;
        else if (k.slice(0, 2) === 'on' && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c == null || c === false) continue;
      if (Array.isArray(c)) c.forEach(function (x) { if (x != null) el.append(x); });
      else el.append(c);
    }
    return el;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  // Spec strings may contain light HTML (<code>, <b>, links). Sanitised when DOMPurify is loaded
  // (always true in the app, where specs can come from the agent).
  function safeHTML(s) {
    s = String(s == null ? '' : s);
    if (window.DOMPurify) return window.DOMPurify.sanitize(s, { ADD_ATTR: ['target'] });
    return s;
  }
  function plain(s) {
    var d = document.createElement('div');
    d.innerHTML = safeHTML(s);
    return d.textContent.replace(/\s+/g, ' ').trim();
  }
  function shuffle(a) {
    a = a.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  var uid = 0;
  function nextId(p) { uid += 1; return (p || 'tw') + '-' + Date.now().toString(36) + '-' + uid; }
  var loading = {};
  function loadScript(name, globalName) {
    if (window[globalName]) return Promise.resolve(window[globalName]);
    if (loading[name]) return loading[name];
    var src = new URL('vendor/' + name, BASE || location.href).href;
    loading[name] = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src;
      s.onload = function () { resolve(window[globalName]); };
      s.onerror = function () { reject(new Error('Could not load ' + src)); };
      document.head.appendChild(s);
    });
    return loading[name];
  }
  function isDark() {
    var r = document.documentElement;
    if (r.dataset.theme === 'dark') return true;
    if (r.dataset.theme === 'light') return false;
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  // Languages outside highlight.js's common bundle, shipped in vendor/lang/.
  var EXTRA_LANGS = ['http', 'dns', 'nginx', 'apache', 'powershell', 'dos', 'x86asm'];
  function ensureLang(hljs, lang) {
    if (!hljs || hljs.getLanguage(lang) || EXTRA_LANGS.indexOf(lang) < 0) return Promise.resolve(hljs);
    var key = 'lang/' + lang + '.min.js';
    if (!loading[key]) {
      loading[key] = new Promise(function (resolve) {
        var s = document.createElement('script');
        s.src = new URL('vendor/' + key, BASE || location.href).href;
        s.onload = s.onerror = function () { resolve(); };
        document.head.appendChild(s);
      });
    }
    return loading[key].then(function () { return hljs; });
  }
  function highlightInto(codeEl, code, lang) {
    codeEl.textContent = code;
    if (!lang || lang === 'text' || lang === 'plain') return;
    loadScript('highlight.min.js', 'hljs').then(function (hljs) { return ensureLang(hljs, lang); }).then(function (hljs) {
      if (!hljs || !hljs.getLanguage(lang)) return;
      codeEl.innerHTML = hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
      codeEl.classList.add('hljs');
    }).catch(function () {});
  }

  // ---------- base class ----------
  class TWidget extends HTMLElement {
    get spec() { return this._spec || null; }
    set spec(v) {
      this._spec = v;
      if (this.isConnected) this._render();
    }
    connectedCallback() {
      if (this._rendered) return;
      var self = this;
      var go = function () { self._render(); };
      if (this._spec || this.querySelector(':scope > script[type="application/json"]')) go();
      else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go, { once: true });
      else go();
    }
    _render() {
      if (!this._spec) {
        var s = this.querySelector(':scope > script[type="application/json"]');
        if (!s) return this._fail('missing spec: add <script type="application/json">{…}</script> inside');
        try { this._spec = JSON.parse(s.textContent); } catch (e) { return this._fail('spec is not valid JSON: ' + e.message); }
      }
      this._rendered = true;
      Array.from(this.children).forEach(function (c) { if (!(c.tagName === 'SCRIPT' && c.type === 'application/json')) c.remove(); });
      Array.from(this.childNodes).forEach(function (c) { if (c.nodeType === 3) c.remove(); });
      this.classList.add('tw');
      try {
        this.render(this._spec);
      } catch (e) {
        this._fail(e.message);
        if (window.console) console.error(e);
      }
    }
    _fail(msg) {
      this.append(h('div', { class: 'tw-error', text: '<' + this.localName + '> ' + msg }));
    }
    mount(node) {
      var old = this.querySelector(':scope > .tw-root');
      if (old) old.remove();
      node.classList.add('tw-root');
      this.append(node);
      return node;
    }
    objective() {
      if (this._spec && this._spec.objective) return this._spec.objective;
      var sec = this.closest('[data-objective]');
      return sec ? sec.getAttribute('data-objective') : null;
    }
    emit(detail) {
      var d = Object.assign({ widget: this.widgetName, id: this.id || (this._spec && this._spec.id) || null, key: this.stateKey(), objective: this.objective() }, detail);
      this.dispatchEvent(new CustomEvent('tutor-event', { detail: d, bubbles: true, composed: true }));
    }
    // Identifies this widget across reloads: its id, else its position among same-type widgets.
    stateKey() {
      return this.id || (this._spec && this._spec.id) || this.localName + '@' + Array.prototype.indexOf.call(document.querySelectorAll(this.localName), this);
    }
    restore() {}
    label(text) { return h('div', { class: 'tw-label', text: text }); }
  }

  // ---------- t-quiz ----------
  class TQuiz extends TWidget {
    get widgetName() { return 'quiz'; }
    render(spec) {
      var self = this;
      var opts = spec.options || [];
      if (!opts.length) throw new Error('options[] is required');
      if (typeof spec.answer !== 'number' || !opts[spec.answer]) throw new Error('answer must be the 0-based index of the correct option');
      var feedback = h('div', { class: 'tw-feedback', hidden: true, 'aria-live': 'polite' });
      var buttons = opts.map(function (o, i) {
        return h('button', { type: 'button', class: 'tw-option', 'data-i': i, onclick: function () { self.choose(i); } },
          h('span', { class: 'tw-letter', text: String.fromCharCode(65 + i) }),
          h('span', { class: 'tw-option-text', html: o }));
      });
      this._buttons = buttons;
      this._feedback = feedback;
      this.mount(h('div', { class: 'tw-card tw-quiz' },
        this.label(spec.label || 'Quick check'),
        h('div', { class: 'tw-q', html: spec.question || '' }),
        h('div', { class: 'tw-options', role: 'group' }, buttons),
        feedback));
    }
    choose(i, silent) {
      var spec = this._spec;
      if (this._answered) return;
      this._answered = true;
      var ok = i === spec.answer;
      this._buttons.forEach(function (b, j) {
        b.disabled = true;
        if (j === spec.answer) b.classList.add('is-right');
        if (j === i && !ok) b.classList.add('is-wrong');
        if (j === i) b.classList.add('is-chosen');
      });
      var self = this;
      this._feedback.hidden = false;
      this._feedback.className = 'tw-feedback ' + (ok ? 'good' : 'bad');
      this._feedback.innerHTML = '';
      this._feedback.append(
        h('strong', { text: ok ? 'Correct.' : 'Not quite — the answer is ' + String.fromCharCode(65 + spec.answer) + '.' }),
        spec.explanation ? h('span', { html: ' ' + spec.explanation }) : '',
        !ok && inApp() ? h('div', { class: 'tw-muted', text: 'Your tutor will follow up in the chat.' }) : '',
        h('button', { type: 'button', class: 'tw-link', text: 'Try again', onclick: function () { self.reset(); } }));
      if (!silent) {
        this.emit({
          question: plain(spec.question), chosen: i, chosenText: plain(spec.options[i]),
          correct: spec.answer, correctText: plain(spec.options[spec.answer]), isCorrect: ok,
        });
      }
    }
    reset() {
      this._answered = false;
      this.render(this._spec);
    }
    restore(ev) { if (typeof ev.chosen === 'number') this.choose(ev.chosen, true); }
  }

  // ---------- t-before-after ----------
  class TBeforeAfter extends TWidget {
    get widgetName() { return 'before-after'; }
    pane(side, p) {
      p = p || {};
      var body;
      if (p.code != null) {
        var code = h('code');
        highlightInto(code, String(p.code), p.lang);
        body = h('pre', { class: 'tw-code' }, code);
      } else if (p.img) body = h('img', { src: p.img, alt: p.alt || p.label || side });
      else if (p.html != null) body = h('div', { class: 'tw-html', html: p.html });
      else body = h('p', { text: p.text || '' });
      return h('div', { class: 'tw-ba-pane tw-ba-' + side },
        h('div', { class: 'tw-ba-tag', text: p.label || (side === 'before' ? 'Before' : 'After') }), body,
        p.note ? h('div', { class: 'tw-ba-note', html: p.note }) : '');
    }
    render(spec) {
      var self = this;
      var mode = spec.mode || 'toggle';
      var before = this.pane('before', spec.before);
      var after = this.pane('after', spec.after);
      var root = h('div', { class: 'tw-card tw-ba tw-ba-mode-' + mode });
      if (spec.title) root.append(this.label(spec.title));
      if (mode === 'side') {
        root.append(h('div', { class: 'tw-ba-side' }, before, after));
      } else if (mode === 'slider') {
        var stage = h('div', { class: 'tw-ba-stage' }, before, after);
        var range = h('input', { type: 'range', min: 0, max: 100, value: 50, class: 'tw-ba-range', 'aria-label': 'Compare before and after' });
        var apply = function () {
          after.style.clipPath = 'inset(0 0 0 ' + range.value + '%)';
          stage.style.setProperty('--tw-split', range.value + '%');
        };
        range.addEventListener('input', apply);
        apply();
        root.append(stage, range);
      } else {
        var bLabel = (spec.before && spec.before.label) || 'Before';
        var aLabel = (spec.after && spec.after.label) || 'After';
        var stage2 = h('div', { class: 'tw-ba-stage tw-ba-toggle' }, before, after);
        var bBtn = h('button', { type: 'button', class: 'tw-seg is-on', text: bLabel });
        var aBtn = h('button', { type: 'button', class: 'tw-seg', text: aLabel });
        var show = function (which) {
          stage2.dataset.show = which;
          bBtn.classList.toggle('is-on', which === 'before');
          aBtn.classList.toggle('is-on', which === 'after');
          if (which === 'after' && !self._sawAfter) { self._sawAfter = true; self.emit({ viewed: 'after' }); }
        };
        bBtn.onclick = function () { show('before'); };
        aBtn.onclick = function () { show('after'); };
        show('before');
        root.append(h('div', { class: 'tw-segs' }, bBtn, aBtn), stage2);
      }
      if (spec.caption) root.append(h('div', { class: 'tw-caption', html: spec.caption }));
      this.mount(root);
    }
  }

  // ---------- t-flow (stepped flowchart / sequence diagram) ----------
  class TFlow extends TWidget {
    get widgetName() { return 'flow'; }
    render(spec) {
      var self = this;
      var steps = spec.steps || [];
      if (!steps.length) throw new Error('steps[] is required');
      var seq = spec.mode === 'sequence';
      var actors = spec.actors || [];
      if (seq && actors.length < 2) throw new Error('sequence mode needs actors[] (2+)');
      this._i = 0;
      var detail = h('div', { class: 'tw-flow-detail', 'aria-live': 'polite' });
      var counter = h('span', { class: 'tw-muted' });
      var prev = h('button', { type: 'button', class: 'tw-btn', text: '◀ Back' });
      var next = h('button', { type: 'button', class: 'tw-btn tw-primary', text: 'Next step ▶' });
      var all = h('button', { type: 'button', class: 'tw-link', text: 'Show all' });
      var list = h('div', { class: seq ? 'tw-seq' : 'tw-steps' });

      var rows = steps.map(function (s, i) {
        var row;
        if (seq) {
          var n = actors.length;
          var f = Math.max(0, actors.indexOf(s.from));
          var t = s.to != null ? actors.indexOf(s.to) : f;
          if (t < 0) t = f;
          var lo = Math.min(f, t), hi = Math.max(f, t);
          var arrow;
          if (f === t) {
            arrow = h('div', { class: 'tw-seq-self', style: 'left:' + ((f + 0.5) / n * 100) + '%' }, h('span', { html: s.label || '' }));
          } else {
            arrow = h('div', {
              class: 'tw-seq-arrow ' + (t > f ? 'right' : 'left'),
              style: 'left:' + ((lo + 0.5) / n * 100) + '%;width:' + ((hi - lo) / n * 100) + '%',
            }, h('span', { class: 'tw-seq-msg', html: s.label || '' }));
          }
          row = h('div', { class: 'tw-seq-row', tabindex: 0 }, h('span', { class: 'tw-seq-num', text: String(i + 1) }), arrow);
        } else {
          row = h('div', { class: 'tw-step', tabindex: 0 },
            h('span', { class: 'tw-step-num', text: String(i + 1) }),
            h('div', { class: 'tw-step-body' }, h('div', { class: 'tw-step-label', html: s.label || '' }),
              s.sub ? h('div', { class: 'tw-muted', html: s.sub }) : ''));
        }
        row.addEventListener('click', function () { if (i <= self._max) self.go(i); });
        row.addEventListener('keydown', function (e) { if (e.key === 'Enter' && i <= self._max) self.go(i); });
        return row;
      });
      if (seq) {
        list.style.setProperty('--n', actors.length);
        list.append(h('div', { class: 'tw-seq-head' }, actors.map(function (a) { return h('div', { class: 'tw-seq-actor', text: a }); })));
        list.append(h('div', { class: 'tw-seq-lanes' }, actors.map(function () { return h('div', { class: 'tw-seq-lane' }); })));
      }
      rows.forEach(function (r) { list.append(r); });

      this._rows = rows;
      this._max = 0;
      this.go = function (i) {
        self._i = i;
        self._max = Math.max(self._max, i);
        rows.forEach(function (r, j) {
          r.classList.toggle('is-hidden', j > self._max);
          r.classList.toggle('is-current', j === i);
          r.classList.toggle('is-done', j < i);
        });
        var s = steps[i];
        detail.innerHTML = '';
        detail.append(h('div', { class: 'tw-flow-detail-title', html: (i + 1) + '. ' + (s.label || '') }));
        if (s.detail) detail.append(h('div', { html: s.detail }));
        if (s.note) detail.append(h('div', { class: 'tw-note', html: s.note }));
        counter.textContent = 'Step ' + (i + 1) + ' of ' + steps.length;
        prev.disabled = i === 0;
        next.disabled = i === steps.length - 1;
        if (i === steps.length - 1 && !self._completed) {
          self._completed = true;
          self.emit({ step: i + 1, total: steps.length, completed: true });
        }
      };
      prev.onclick = function () { self.go(Math.max(0, self._i - 1)); };
      next.onclick = function () { self.go(Math.min(steps.length - 1, self._i + 1)); };
      all.onclick = function () { self._max = steps.length - 1; self.go(self._i); };

      this.mount(h('div', { class: 'tw-card tw-flow' },
        spec.title ? this.label(spec.title) : this.label(seq ? 'Sequence' : 'Flow'),
        list, detail,
        h('div', { class: 'tw-controls' }, prev, next, counter, all)));
      this.go(0);
    }
  }

  // ---------- t-diagram (Mermaid or inline SVG, clickable hotspots) ----------
  // Re-initialised before every render so diagrams follow the current light/dark theme.
  function getMermaid() {
    return loadScript('mermaid.min.js', 'mermaid').then(function (m) {
      m.initialize({ startOnLoad: false, securityLevel: 'strict', theme: isDark() ? 'dark' : 'neutral', fontFamily: 'inherit' });
      return m;
    });
  }
  // Re-render Mermaid diagrams after a theme change (everything else is pure CSS).
  function refreshTheme() {
    document.querySelectorAll('t-diagram').forEach(function (d) {
      if (d.spec && d.spec.mermaid) d.spec = d.spec;
    });
  }
  // theme: 'light' | 'dark' | '' (follow the OS)
  function setTheme(theme) {
    var r = document.documentElement;
    if (theme === 'light' || theme === 'dark') r.dataset.theme = theme;
    else delete r.dataset.theme;
    refreshTheme();
  }
  if (window.matchMedia) {
    var mq = window.matchMedia('(prefers-color-scheme: dark)');
    var onOsChange = function () { if (!document.documentElement.dataset.theme) refreshTheme(); };
    if (mq.addEventListener) mq.addEventListener('change', onOsChange);
  }
  class TDiagram extends TWidget {
    get widgetName() { return 'diagram'; }
    render(spec) {
      var self = this;
      var stage = h('div', { class: 'tw-diagram-stage' });
      var detail = h('div', { class: 'tw-diagram-detail', 'aria-live': 'polite' });
      var hs = spec.hotspots || [];
      if (hs.length) detail.append(h('div', { class: 'tw-muted', text: 'Click a highlighted part of the diagram to learn more.' }));
      this.mount(h('div', { class: 'tw-card tw-diagram' },
        spec.title ? this.label(spec.title) : '',
        stage,
        spec.caption ? h('div', { class: 'tw-caption', html: spec.caption }) : '',
        hs.length ? detail : ''));

      var wire = function () {
        var svg = stage.querySelector('svg');
        if (!svg) return;
        hs.forEach(function (spot) {
          var id = spot.id;
          var el = null;
          try { el = svg.querySelector('#' + CSS.escape(id)); } catch (e) {}
          if (!el) el = svg.querySelector('[data-id="' + CSS.escape(id) + '"]');
          if (!el) {
            var nodes = svg.querySelectorAll('g.node, g.cluster, g[id]');
            for (var k = 0; k < nodes.length; k++) {
              var nid = nodes[k].id || '';
              if (nid.indexOf('-' + id + '-') >= 0 || nid.slice(-(id.length + 1)) === '-' + id) { el = nodes[k]; break; }
            }
          }
          if (!el) return;
          el.classList.add('tw-hot');
          el.setAttribute('tabindex', '0');
          el.setAttribute('role', 'button');
          var open = function () {
            svg.querySelectorAll('.tw-hot-on').forEach(function (x) { x.classList.remove('tw-hot-on'); });
            el.classList.add('tw-hot-on');
            detail.innerHTML = '';
            detail.append(h('div', { class: 'tw-flow-detail-title', html: spot.title || id }), h('div', { html: spot.detail || '' }));
            self.emit({ hotspot: id });
          };
          el.addEventListener('click', open);
          el.addEventListener('keydown', function (e) { if (e.key === 'Enter') open(); });
        });
      };

      if (spec.mermaid) {
        stage.append(h('div', { class: 'tw-muted', text: 'Rendering diagram…' }));
        getMermaid().then(function (m) {
          return m.render(nextId('mmd'), String(spec.mermaid));
        }).then(function (out) {
          stage.innerHTML = out.svg;
          wire();
        }).catch(function (e) {
          stage.innerHTML = '';
          stage.append(h('div', { class: 'tw-error', text: 'Diagram error: ' + (e && e.message ? e.message : e) }), h('pre', { class: 'tw-code', text: spec.mermaid }));
        });
      } else if (spec.svg) {
        stage.innerHTML = window.DOMPurify
          ? window.DOMPurify.sanitize(spec.svg, { USE_PROFILES: { svg: true, svgFilters: true } })
          : spec.svg;
        wire();
      } else if (spec.img) {
        stage.append(h('img', { src: spec.img, alt: spec.alt || spec.title || 'diagram' }));
      } else throw new Error('needs mermaid, svg or img');
    }
  }

  // ---------- t-reveal (retrieval-practice flashcards) ----------
  class TReveal extends TWidget {
    get widgetName() { return 'reveal'; }
    render(spec) {
      var self = this;
      var cards = spec.cards || [{ front: spec.front, back: spec.back }];
      var i = 0;
      var tally = { 'got it': 0, partly: 0, missed: 0 };
      var root = h('div', { class: 'tw-card tw-reveal' });
      var draw = function () {
        root.innerHTML = '';
        root.append(self.label((spec.title || 'Recall') + (cards.length > 1 ? ' · ' + Math.min(i + 1, cards.length) + '/' + cards.length : '')));
        if (i >= cards.length) {
          root.append(h('p', { text: 'Done: ' + tally['got it'] + ' got it, ' + tally.partly + ' partly, ' + tally.missed + ' missed.' }),
            h('button', { type: 'button', class: 'tw-btn', text: 'Go again', onclick: function () { i = 0; tally = { 'got it': 0, partly: 0, missed: 0 }; draw(); } }));
          return;
        }
        var c = cards[i];
        var back = h('div', { class: 'tw-reveal-back', hidden: true, html: c.back || '' });
        var rate = h('div', { class: 'tw-controls', hidden: true },
          ['missed', 'partly', 'got it'].map(function (r) {
            return h('button', { type: 'button', class: 'tw-btn tw-rate-' + r.replace(' ', '-'), text: r === 'got it' ? 'Got it' : r === 'partly' ? 'Partly' : 'Missed it',
              onclick: function () { tally[r]++; self.emit({ front: plain(c.front), rating: r, card: i + 1 }); i++; draw(); } });
          }));
        var show = h('button', { type: 'button', class: 'tw-btn tw-primary', text: 'Show answer' });
        show.onclick = function () { back.hidden = false; rate.hidden = false; show.remove(); };
        root.append(h('div', { class: 'tw-reveal-front', html: c.front || '' }),
          h('div', { class: 'tw-muted', text: 'Answer in your head first, then reveal.' }), show, back, rate);
      };
      this._resume = function (ratings) {
        i = 0;
        tally = { 'got it': 0, partly: 0, missed: 0 };
        while (i < cards.length && ratings[i] in tally) { tally[ratings[i]]++; i++; }
        draw();
      };
      draw();
      this.mount(root);
    }
    restore(ev) { if (ev.ratings && this._resume) this._resume(ev.ratings); }
  }

  // ---------- t-order (drag steps into order) ----------
  class TOrder extends TWidget {
    get widgetName() { return 'order'; }
    render(spec) {
      var self = this;
      var items = spec.items || [];
      if (items.length < 2) throw new Error('items[] (in the correct order) needs 2+ entries');
      var order = shuffle(items.map(function (_, i) { return i; }));
      if (order.every(function (v, i) { return v === i; })) order.reverse();
      var list = h('ol', { class: 'tw-order-list' });
      var feedback = h('div', { class: 'tw-feedback', hidden: true });
      var dragging = null;
      var draw = function (marks) {
        list.innerHTML = '';
        order.forEach(function (idx, pos) {
          var li = h('li', { class: 'tw-order-item' + (marks ? (marks[pos] ? ' is-right' : ' is-wrong') : ''), draggable: 'true', 'data-pos': pos },
            h('span', { class: 'tw-grip', 'aria-hidden': 'true', text: '⋮⋮' }),
            h('span', { class: 'tw-order-text', html: items[idx] }),
            h('span', { class: 'tw-order-btns' },
              h('button', { type: 'button', class: 'tw-icon', 'aria-label': 'Move up', text: '▲', disabled: pos === 0, onclick: function () { move(pos, pos - 1); } }),
              h('button', { type: 'button', class: 'tw-icon', 'aria-label': 'Move down', text: '▼', disabled: pos === order.length - 1, onclick: function () { move(pos, pos + 1); } })));
          li.addEventListener('dragstart', function (e) { dragging = pos; li.classList.add('is-drag'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(pos)); });
          li.addEventListener('dragend', function () { li.classList.remove('is-drag'); });
          li.addEventListener('dragover', function (e) { e.preventDefault(); li.classList.add('is-over'); });
          li.addEventListener('dragleave', function () { li.classList.remove('is-over'); });
          li.addEventListener('drop', function (e) { e.preventDefault(); if (dragging != null && dragging !== pos) move(dragging, pos); dragging = null; });
          list.append(li);
        });
      };
      var move = function (from, to) {
        var v = order.splice(from, 1)[0];
        order.splice(to, 0, v);
        feedback.hidden = true;
        draw();
      };
      this._check = function (silent) {
        var marks = order.map(function (v, i) { return v === i; });
        var n = marks.filter(Boolean).length;
        var ok = n === items.length;
        draw(marks);
        feedback.hidden = false;
        feedback.className = 'tw-feedback ' + (ok ? 'good' : 'bad');
        feedback.innerHTML = '';
        feedback.append(h('strong', { text: ok ? 'Correct order.' : n + ' of ' + items.length + ' in the right place. Rearrange and check again.' }),
          ok && spec.explanation ? h('span', { html: ' ' + spec.explanation }) : '');
        if (!silent) self.emit({ submitted: order.map(function (i) { return plain(items[i]); }), isCorrect: ok, correctCount: n, total: items.length });
      };
      draw();
      this.mount(h('div', { class: 'tw-card tw-order' },
        this.label(spec.title || 'Put these in order'),
        spec.prompt ? h('div', { class: 'tw-q', html: spec.prompt }) : '',
        list,
        h('div', { class: 'tw-controls' }, h('button', { type: 'button', class: 'tw-btn tw-primary', text: 'Check order', onclick: function () { self._check(); } })),
        feedback));
      this._setOrder = function (o) { order = o; };
    }
    restore(ev) {
      if (!ev.submitted) return;
      var items = this._spec.items.map(plain);
      var o = ev.submitted.map(function (t) { return items.indexOf(t); });
      if (o.every(function (x) { return x >= 0; })) { this._setOrder(o); this._check(true); }
    }
  }

  // ---------- t-fill (fill in the blanks, or free text graded by the tutor) ----------
  class TFill extends TWidget {
    get widgetName() { return 'fill'; }
    render(spec) {
      if (spec.free || !spec.text) return this.renderFree(spec);
      var self = this;
      var inputs = [];
      var expected = [];
      var body = h('div', { class: 'tw-fill-text' });
      var parts = String(spec.text).split(/\[\[([^\]]+)\]\]/);
      parts.forEach(function (p, i) {
        if (i % 2 === 0) { if (p) body.append(h('span', { html: p })); return; }
        var accept = p.split('|').map(function (s) { return s.trim(); });
        expected.push(accept);
        var w = Math.max.apply(null, accept.map(function (a) { return a.length; }));
        var inp = h('input', { type: 'text', class: 'tw-blank', size: Math.max(4, w + 1), 'aria-label': 'blank ' + expected.length, autocomplete: 'off', spellcheck: 'false' });
        inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') self._check(); });
        inputs.push(inp);
        body.append(inp);
      });
      var norm = function (s) {
        s = String(s).trim().replace(/\s+/g, ' ');
        return spec.caseSensitive ? s : s.toLowerCase();
      };
      var feedback = h('div', { class: 'tw-feedback', hidden: true });
      this._check = function (silent) {
        var results = inputs.map(function (inp, i) {
          var ok = expected[i].some(function (a) { return norm(a) === norm(inp.value); });
          inp.classList.toggle('is-right', ok);
          inp.classList.toggle('is-wrong', !ok);
          return ok;
        });
        var all = results.every(Boolean);
        feedback.hidden = false;
        feedback.className = 'tw-feedback ' + (all ? 'good' : 'bad');
        feedback.innerHTML = '';
        feedback.append(h('strong', { text: all ? 'All correct.' : results.filter(Boolean).length + ' of ' + results.length + ' correct.' }),
          !all ? h('button', { type: 'button', class: 'tw-link', text: 'Show answers', onclick: function () {
            inputs.forEach(function (inp, i) { if (!results[i]) { inp.value = expected[i][0]; inp.classList.add('is-shown'); } });
          } }) : '',
          all && spec.explanation ? h('span', { html: ' ' + spec.explanation }) : '');
        if (!silent) {
          self.emit({ answers: inputs.map(function (i) { return i.value; }), expected: expected.map(function (e) { return e[0]; }), results: results, isCorrect: all });
        }
      };
      this._inputs = inputs;
      this.mount(h('div', { class: 'tw-card tw-fill' },
        this.label(spec.title || 'Fill in the blanks'),
        spec.prompt ? h('div', { class: 'tw-q', html: spec.prompt }) : '',
        body,
        h('div', { class: 'tw-controls' }, h('button', { type: 'button', class: 'tw-btn tw-primary', text: 'Check', onclick: function () { self._check(); } })),
        feedback));
    }
    renderFree(spec) {
      var self = this;
      var ta = h('textarea', { class: 'tw-textarea', rows: spec.rows || 4, placeholder: spec.placeholder || 'Type your answer in your own words…' });
      var out = h('div', { class: 'tw-feedback', hidden: true });
      var btn = h('button', { type: 'button', class: 'tw-btn tw-primary', text: inApp() ? 'Send to tutor' : 'Check' });
      this._ta = ta;
      this._submit = function (silent) {
        if (!ta.value.trim()) { ta.focus(); return; }
        out.hidden = false;
        out.className = 'tw-feedback';
        out.innerHTML = '';
        if (inApp()) {
          out.append(h('span', { text: 'Sent — your tutor will give feedback in the chat.' }));
          ta.readOnly = true;
          btn.disabled = true;
        } else if (spec.modelAnswer) {
          out.append(h('strong', { text: 'Compare with a model answer: ' }), h('span', { html: spec.modelAnswer }));
        } else {
          out.append(h('span', { text: 'Open this lesson in the tutor app to get feedback on your answer.' }));
        }
        if (!silent) self.emit({ free: true, prompt: plain(spec.prompt), answer: ta.value.trim() });
      };
      btn.onclick = function () { self._submit(); };
      this.mount(h('div', { class: 'tw-card tw-fill tw-free' },
        this.label(spec.title || 'Explain it'),
        h('div', { class: 'tw-q', html: spec.prompt || '' }),
        ta, h('div', { class: 'tw-controls' }, btn), out));
    }
    restore(ev) {
      if (ev.free && this._ta) { this._ta.value = ev.answer || ''; this._submit(true); }
      else if (ev.answers && this._inputs) {
        var inputs = this._inputs;
        ev.answers.forEach(function (a, i) { if (inputs[i]) inputs[i].value = a; });
        this._check(true);
      }
    }
  }

  // ---------- t-terminal (scripted terminal simulation) ----------
  class TTerminal extends TWidget {
    get widgetName() { return 'terminal'; }
    render(spec) {
      var self = this;
      var steps = spec.steps || [];
      if (!steps.length) throw new Error('steps[] is required');
      var prompt = spec.prompt != null ? spec.prompt : '$ ';
      var screen = h('pre', { class: 'tw-term-screen', 'aria-live': 'polite' });
      var note = h('div', { class: 'tw-note', hidden: true });
      var i = 0;
      var busy = false;
      var runBtn = h('button', { type: 'button', class: 'tw-btn tw-primary', text: 'Run next ▶' });
      var allBtn = h('button', { type: 'button', class: 'tw-link', text: 'Run all' });
      var resetBtn = h('button', { type: 'button', class: 'tw-link', text: 'Reset' });
      var input = spec.interactive ? h('input', { class: 'tw-term-input', type: 'text', placeholder: 'type the command and press Enter', spellcheck: 'false', autocomplete: 'off' }) : null;
      var line = function (cls, text) { var s = h('span', { class: cls, text: text }); screen.append(s); return s; };
      var norm = function (s) { return String(s).trim().replace(/\s+/g, ' '); };
      var finishStep = function (s) {
        if (s.output) line('tw-term-out', s.output.replace(/\n?$/, '\n'));
        screen.scrollTop = screen.scrollHeight;
        note.hidden = !s.note;
        if (s.note) note.innerHTML = safeHTML(s.note);
        i++;
        busy = false;
        update();
        if (i === steps.length) self.emit({ completed: true, step: i, total: steps.length });
      };
      var type = function (s, instant) {
        busy = true;
        update();
        line('tw-term-prompt', prompt);
        var cmdSpan = line('tw-term-cmd', '');
        if (instant) { cmdSpan.textContent = s.cmd + '\n'; return finishStep(s); }
        var k = 0;
        var tick = function () {
          k += 2;
          cmdSpan.textContent = s.cmd.slice(0, k);
          if (k < s.cmd.length) setTimeout(tick, 18);
          else { cmdSpan.textContent = s.cmd + '\n'; setTimeout(function () { finishStep(s); }, 250); }
        };
        tick();
      };
      var update = function () {
        var done = i >= steps.length;
        runBtn.disabled = busy || done || !!spec.interactive;
        allBtn.disabled = busy || done;
        if (input) {
          input.disabled = busy || done;
          input.placeholder = done ? 'simulation complete' : (steps[i].hint || 'type the command and press Enter');
        }
      };
      runBtn.onclick = function () { if (!busy && i < steps.length) type(steps[i]); };
      allBtn.onclick = function () { while (i < steps.length) type(steps[i], true); };
      resetBtn.onclick = function () { i = 0; busy = false; screen.textContent = ''; note.hidden = true; if (spec.intro) line('tw-term-out', spec.intro + '\n'); update(); };
      if (input) {
        input.addEventListener('keydown', function (e) {
          if (e.key !== 'Enter' || busy || i >= steps.length) return;
          var typed = input.value;
          var s = steps[i];
          var accept = [s.cmd].concat(s.accept || []);
          if (accept.some(function (a) { return norm(a) === norm(typed); })) {
            input.value = '';
            line('tw-term-prompt', prompt);
            line('tw-term-cmd', s.cmd + '\n');
            finishStep(s);
          } else {
            line('tw-term-prompt', prompt);
            line('tw-term-cmd', typed + '\n');
            line('tw-term-err', (s.wrong || 'Not quite. Hint: ' + (s.hint || 'check the expected command')) + '\n');
            self.emit({ step: i + 1, typed: typed, completed: false });
          }
        });
      }
      if (spec.intro) line('tw-term-out', spec.intro + '\n');
      update();
      this.mount(h('div', { class: 'tw-card tw-term' },
        h('div', { class: 'tw-term-bar' }, h('span', { class: 'tw-dots' }, h('i'), h('i'), h('i')), h('span', { text: spec.title || 'terminal' })),
        screen, input,
        h('div', { class: 'tw-controls' }, spec.interactive ? '' : runBtn, allBtn, resetBtn),
        note));
    }
  }

  // ---------- t-annotate (annotated code, log or packet) ----------
  class TAnnotate extends TWidget {
    get widgetName() { return 'annotate'; }
    render(spec) {
      var self = this;
      var lines = String(spec.code || '').replace(/\n$/, '').split('\n');
      var notes = (spec.notes || []).map(function (n, k) {
        var r = n.lines || [n.line, n.line];
        return { k: k + 1, from: r[0], to: r[1] == null ? r[0] : r[1], label: n.label, text: n.text || '' };
      });
      var pre = h('div', { class: 'tw-ann-code' });
      var lineEls = lines.map(function (ln, idx) {
        var no = idx + (spec.startLine || 1);
        var code = h('code', { class: 'tw-ann-src' });
        highlightInto(code, ln || ' ', spec.lang);
        var marks = notes.filter(function (n) { return n.from === no; }).map(function (n) {
          return h('button', { type: 'button', class: 'tw-ann-mark', text: String(n.k), 'aria-label': 'Note ' + n.k, onclick: function () { open(n); } });
        });
        var el = h('div', { class: 'tw-ann-line' }, h('span', { class: 'tw-ann-no', text: String(no) }), code, h('span', { class: 'tw-ann-marks' }, marks));
        el.dataset.no = no;
        if (notes.some(function (n) { return no >= n.from && no <= n.to; })) el.classList.add('has-note');
        return el;
      });
      lineEls.forEach(function (e) { pre.append(e); });
      var callouts = h('ol', { class: 'tw-ann-notes' });
      var noteEls = notes.map(function (n) {
        var li = h('li', { tabindex: 0 }, n.label ? h('strong', { html: n.label + ' ' }) : '', h('span', { html: n.text }));
        li.addEventListener('click', function () { open(n); });
        li.addEventListener('keydown', function (e) { if (e.key === 'Enter') open(n); });
        callouts.append(li);
        return li;
      });
      var open = function (n) {
        lineEls.forEach(function (e) { var no = +e.dataset.no; e.classList.toggle('is-active', no >= n.from && no <= n.to); });
        noteEls.forEach(function (e, j) { e.classList.toggle('is-active', j === n.k - 1); });
        self.emit({ note: n.k });
      };
      this.mount(h('div', { class: 'tw-card tw-ann' },
        spec.title ? this.label(spec.title) : '',
        pre, notes.length ? callouts : '',
        spec.caption ? h('div', { class: 'tw-caption', html: spec.caption }) : ''));
    }
  }

  // ---------- t-challenge (task → submit to the tutor for grading) ----------
  class TChallenge extends TWidget {
    get widgetName() { return 'challenge'; }
    render(spec) {
      var self = this;
      var hints = spec.hints || [];
      var shown = 0;
      var hintBox = h('ol', { class: 'tw-hints' });
      var hintBtn = hints.length ? h('button', { type: 'button', class: 'tw-link', text: 'Need a hint? (' + hints.length + ')' }) : null;
      if (hintBtn) {
        hintBtn.onclick = function () {
          if (shown >= hints.length) return;
          hintBox.append(h('li', { html: hints[shown] }));
          shown++;
          hintBtn.textContent = shown < hints.length ? 'Another hint (' + (hints.length - shown) + ' left)' : 'No more hints';
          hintBtn.disabled = shown >= hints.length;
        };
      }
      var ta = h('textarea', { class: 'tw-textarea', rows: spec.rows || 6, placeholder: spec.placeholder || 'Your answer, command, or reasoning…' });
      var out = h('div', { class: 'tw-feedback', hidden: true });
      var btn = h('button', { type: 'button', class: 'tw-btn tw-primary', text: inApp() ? 'Submit to tutor' : 'Submit' });
      this._ta = ta;
      this._submit = function (silent) {
        if (!ta.value.trim()) { ta.focus(); return; }
        out.hidden = false;
        out.innerHTML = '';
        if (inApp()) {
          out.append(h('span', { text: 'Submitted — your tutor is grading it in the chat.' }));
          ta.readOnly = true;
          btn.disabled = true;
        } else {
          if (spec.rubric) out.append(h('strong', { text: 'Check yourself against: ' }), h('ul', {}, spec.rubric.map(function (r) { return h('li', { html: r }); })));
          if (spec.modelAnswer) out.append(h('strong', { text: 'Model answer: ' }), h('div', { html: spec.modelAnswer }));
          if (!spec.rubric && !spec.modelAnswer) out.append(h('span', { text: 'Open this lesson in the tutor app to get it graded.' }));
        }
        if (!silent) self.emit({ task: plain(spec.task), submission: ta.value.trim(), hintsUsed: shown });
      };
      btn.onclick = function () { self._submit(); };
      this.mount(h('div', { class: 'tw-card tw-challenge' },
        this.label(spec.title || 'Challenge'),
        h('div', { class: 'tw-q', html: spec.task || '' }),
        hintBox, ta,
        h('div', { class: 'tw-controls' }, btn, hintBtn),
        out));
    }
    restore(ev) {
      if (this._ta && ev.submission) { this._ta.value = ev.submission; this._submit(true); }
    }
  }

  var TAGS = {
    quiz: ['t-quiz', TQuiz],
    'before-after': ['t-before-after', TBeforeAfter],
    flow: ['t-flow', TFlow],
    diagram: ['t-diagram', TDiagram],
    reveal: ['t-reveal', TReveal],
    order: ['t-order', TOrder],
    fill: ['t-fill', TFill],
    terminal: ['t-terminal', TTerminal],
    annotate: ['t-annotate', TAnnotate],
    challenge: ['t-challenge', TChallenge],
  };
  Object.keys(TAGS).forEach(function (k) {
    if (!customElements.get(TAGS[k][0])) customElements.define(TAGS[k][0], TAGS[k][1]);
  });

  window.TutorWidgets = {
    types: Object.keys(TAGS),
    create: function (type, spec, id) {
      var t = TAGS[type];
      if (!t) throw new Error('unknown widget type ' + type);
      var el = document.createElement(t[0]);
      if (id) el.id = id;
      el.spec = spec || {};
      return el;
    },
    getMermaid: getMermaid,
    safeHTML: safeHTML,
    setTheme: setTheme,
    refreshTheme: refreshTheme,
  };

  // ---------- lesson ↔ app bridge (only when embedded in the tutor app) ----------
  if (!EMBEDDED) return;
  var post = function (msg) {
    msg.source = 'tutor-lesson';
    try { window.parent.postMessage(msg, location.origin === 'null' ? '*' : location.origin); } catch (e) {}
  };
  var lessonId = (location.pathname.split('/').pop() || '').replace(/\.html$/i, '');

  function setup() {
    document.documentElement.classList.add('t-embedded');
    document.addEventListener('tutor-event', function (e) {
      post({ type: 'event', event: Object.assign({ source: 'lesson', lessonId: lessonId }, e.detail) });
    });

    // Sections the tutor reveals step by step: collapsed behind a bar until shown.
    document.querySelectorAll('section[data-reveal="tutor"]').forEach(function (sec) {
      var title = sec.querySelector('h1,h2,h3,h4');
      var bar = h('button', { type: 'button', class: 'tw-reveal-bar' },
        h('span', { text: '▸ ' + (title ? title.textContent : 'Next section') }), h('span', { class: 'tw-muted', text: 'your tutor will open this — or click to peek' }));
      bar.onclick = function () { reveal(sec); };
      sec.prepend(bar);
    });

    var seen = {};
    if ('IntersectionObserver' in window) {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          var id = en.target.id;
          if (en.isIntersecting && id && !seen[id]) {
            seen[id] = true;
            post({ type: 'event', event: { source: 'lesson', lessonId: lessonId, widget: 'section', id: id, objective: en.target.getAttribute('data-objective') } });
          }
        });
      }, { threshold: 0.5 });
      document.querySelectorAll('section[id]').forEach(function (s) { io.observe(s); });
    }

    // "Ask about this": floating button on text selection.
    var askBtn = h('button', { type: 'button', class: 'tw-ask', text: 'Ask about this' });
    askBtn.hidden = true;
    document.body.append(askBtn);
    var pending = null;
    document.addEventListener('mouseup', function (e) {
      if (e.target === askBtn) return;
      setTimeout(function () {
        var sel = window.getSelection();
        var text = sel ? sel.toString().trim() : '';
        if (!text || text.length < 3 || !sel.rangeCount) { askBtn.hidden = true; pending = null; return; }
        var rect = sel.getRangeAt(0).getBoundingClientRect();
        var sec = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement).closest('section[id]');
        pending = { text: text.slice(0, 2000), sectionId: sec ? sec.id : null };
        askBtn.style.top = (window.scrollY + rect.bottom + 6) + 'px';
        askBtn.style.left = (window.scrollX + Math.max(8, Math.min(rect.left, document.documentElement.clientWidth - 150))) + 'px';
        askBtn.hidden = false;
      }, 0);
    });
    askBtn.addEventListener('mousedown', function (e) { e.preventDefault(); });
    askBtn.addEventListener('click', function () {
      if (pending) post({ type: 'ask', lessonId: lessonId, text: pending.text, sectionId: pending.sectionId });
      askBtn.hidden = true;
      var sel = window.getSelection();
      if (sel) sel.removeAllRanges();
    });

    var restore = function (answers) {
      var byKey = {};
      (answers || []).forEach(function (a) { byKey[a.key] = a; });
      document.querySelectorAll(window.TutorWidgets.types.map(function (t) { return 't-' + t; }).join(',')).forEach(function (w) {
        var saved = w.stateKey && byKey[w.stateKey()];
        if (!saved) return;
        try { w.restore(saved); } catch (e) { if (window.console) console.error(e); }
      });
    };

    window.addEventListener('message', function (e) {
      if (e.source !== window.parent) return;
      var m = e.data || {};
      if (m.source !== 'tutor-app') return;
      if (m.cmd === 'show_section') showSection(m.sectionId);
      if (m.cmd === 'theme') setTheme(m.theme);
      if (m.cmd === 'restore') restore(m.answers);
    });
    post({ type: 'ready', lessonId: lessonId });
  }

  function reveal(sec) {
    sec.classList.add('tw-revealed');
    var bar = sec.querySelector(':scope > .tw-reveal-bar');
    if (bar) bar.remove();
  }
  function showSection(id) {
    var sec = document.getElementById(id);
    if (!sec) return;
    reveal(sec);
    sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
    sec.classList.remove('tw-spotlight');
    void sec.offsetWidth;
    sec.classList.add('tw-spotlight');
    setTimeout(function () { sec.classList.remove('tw-spotlight'); }, 2600);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setup, { once: true });
  else setup();
})();
