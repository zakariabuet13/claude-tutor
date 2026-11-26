// Chat manager: one ClaudeSession per active chat, transcript persistence, event queueing.
// Chat ids: a lesson id (e.g. "0001-tls-handshake"), "_general", "_review" or "_author".
import fs from 'node:fs';
import path from 'node:path';
import { ClaudeSession } from './claude-session.js';
import { buildPreamble, buildResumeNote } from './context.js';
import { formatEvent } from './events.js';

const MAX_LIVE = 3;
const BUILTIN_TOOLS = ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'WebSearch', 'WebFetch'];

export class ChatManager {
  constructor(app) {
    this.app = app; // { workspace, store, progress, lessons, broadcast, runDir, port, token, files }
    this.chats = new Map();
    this.rateLimit = null;
  }

  kindOf(chatId) {
    if (chatId === '_author') return 'author';
    if (chatId === '_review') return 'review';
    if (chatId === '_general') return 'general';
    return 'lesson';
  }

  get(chatId) {
    let c = this.chats.get(chatId);
    if (!c) {
      const kind = this.kindOf(chatId);
      if (kind === 'lesson' && !this.app.lessons.get(chatId)) throw new Error(`unknown lesson ${chatId}`);
      c = { id: chatId, kind, lessonId: kind === 'lesson' ? chatId : null, session: null, queued: [], needsPreamble: false, needsResumeNote: false, lastSent: null, retried: false, stopping: false };
      this.chats.set(chatId, c);
    }
    return c;
  }

  status(chatId) {
    const c = this.chats.get(chatId);
    return { chatId, alive: !!c?.session?.alive, busy: !!c?.session?.busy, sessionId: c?.session?.sessionId || this.app.store.getSessionId(chatId) };
  }

  emit(chatId, ev) {
    this.app.broadcast({ type: 'chat_event', chatId, ev });
  }

  record(chatId, entry) {
    this.app.store.appendChat(chatId, entry);
    this.emit(chatId, { kind: 'entry', entry: { ts: Date.now(), ...entry } });
  }

  history(chatId) {
    return this.app.store.readChat(chatId);
  }

  #mcpConfig(chatId) {
    const file = path.join(this.app.runDir, `mcp-${chatId.replace(/[^\w.-]/g, '_')}.json`);
    const cfg = {
      mcpServers: {
        tutor: {
          type: 'stdio',
          command: process.execPath,
          args: [this.app.files.mcpServer],
          env: { TUTOR_PORT: String(this.app.port), TUTOR_TOKEN: this.app.token, TUTOR_CHAT_ID: chatId },
        },
      },
    };
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2), 'utf8');
    return file;
  }

  #ensureSession(c) {
    if (c.session?.alive) return c.session;
    this.#evict(c.id);
    const settings = this.app.store.getSettings();
    const resume = this.app.store.getSessionId(c.id);
    const isAuthor = c.kind === 'author';
    const s = new ClaudeSession({
      cwd: this.app.workspace,
      bin: process.env.TUTOR_CLAUDE_BIN || 'claude',
      model: isAuthor ? (settings.authorModel || settings.model) : settings.model,
      effort: settings.effort || '',
      resume,
      systemPromptFile: isAuthor ? this.app.files.authorPrompt() : this.app.files.persona(),
      mcpConfigFile: this.#mcpConfig(c.id),
      tools: BUILTIN_TOOLS,
      allowedTools: [...BUILTIN_TOOLS, 'mcp__tutor'],
      name: `tutor: ${c.id}`,
    });
    c.session = s;
    c.needsPreamble = !resume;
    c.needsResumeNote = !!resume;
    c.stopping = false;
    this.#wire(c, s);
    s.start();
    return s;
  }

  #evict(exceptId) {
    const live = [...this.chats.values()].filter((c) => c.session?.alive && c.id !== exceptId);
    if (live.length < MAX_LIVE) return;
    live.sort((a, b) => a.session.lastActive - b.session.lastActive);
    for (const c of live) {
      if (live.filter((x) => x.session.alive).length < MAX_LIVE) break;
      if (!c.session.busy) c.session.kill();
    }
  }

  #wire(c, s) {
    const id = c.id;
    s.on('init', (i) => {
      if (i.sessionId && i.sessionId !== this.app.store.getSessionId(id)) this.app.store.setSessionId(id, i.sessionId);
      if (!c.initReported) {
        c.initReported = true;
        this.emit(id, { kind: 'init', model: i.model, apiKeySource: i.apiKeySource, mcp: i.mcpServers });
        if (i.apiKeySource && i.apiKeySource !== 'none') {
          this.record(id, { t: 'error', text: `Warning: claude reports apiKeySource="${i.apiKeySource}". This session may be billed to an API key, not your subscription.` });
        }
        const tutorMcp = (i.mcpServers || []).find((m) => m.name === 'tutor');
        if (tutorMcp && tutorMcp.status !== 'connected') {
          this.record(id, { t: 'error', text: `Tutor tools failed to load (MCP status: ${tutorMcp.status}). Widgets and progress saving will not work in this session.` });
        }
      }
    });
    s.on('busy', (busy) => this.emit(id, { kind: 'busy', busy }));
    s.on('thinking', () => this.emit(id, { kind: 'thinking' }));
    s.on('text_start', () => this.emit(id, { kind: 'text_start' }));
    s.on('delta', (text) => this.emit(id, { kind: 'delta', text }));
    s.on('assistant_text', (text) => {
      this.app.store.appendChat(id, { t: 'assistant', text });
      this.emit(id, { kind: 'assistant_text', text });
    });
    s.on('tool_start', ({ name }) => this.emit(id, { kind: 'tool_start', name }));
    s.on('tool_use', ({ name, input }) => {
      if (name.startsWith('mcp__tutor__')) return; // those produce their own entries
      this.record(id, { t: 'tool', name, summary: toolSummary(name, input, this.app.workspace) });
    });
    s.on('notice', (text) => this.record(id, { t: 'notice', text }));
    s.on('rate_limit', (info) => {
      this.rateLimit = info;
      this.app.broadcast({ type: 'rate_limit', info });
    });
    s.on('result', (r) => {
      c.retried = false;
      if (r.terminalReason && /abort/i.test(r.terminalReason)) {
        this.record(id, { t: 'notice', text: 'Stopped.' });
      } else if (r.isError) {
        this.record(id, { t: 'error', text: describeError(r, this.rateLimit) });
      }
      this.emit(id, { kind: 'result', isError: r.isError });
    });
    s.on('fatal', ({ message }) => this.record(id, { t: 'error', text: message }));
    s.on('log', (line) => this.app.log(`[${id}] ${line}`));
    s.on('exit', ({ code, stderr, wasBusy }) => {
      this.emit(id, { kind: 'busy', busy: false });
      if (c.session !== s) return;
      if (code === 0 || c.stopping) return;
      if (/no conversation found|session.*not found|could not resume/i.test(stderr) && !c.retried) {
        // Stored session is gone: start fresh with a full preamble and resend.
        this.app.store.setSessionId(id, null);
        c.retried = true;
        this.record(id, { t: 'notice', text: 'The previous session could not be resumed; starting a fresh one with your progress loaded.' });
        if (c.lastSent) this.send(id, c.lastSent);
        return;
      }
      this.app.log(`[${id}] claude exited code=${code}\n${stderr}`);
      this.record(id, { t: 'error', text: `The tutor process exited (code ${code}).${stderr ? ' ' + stderr.split('\n').slice(-3).join(' ') : ''} Send another message to restart it.` });
    });
  }

  open(chatId) {
    const c = this.get(chatId);
    this.#ensureSession(c); // warm start; idle processes cost no usage
    return this.status(chatId);
  }

  /**
   * @param {string} chatId
   * @param {{text?: string, display?: string, isEvent?: boolean}} msg
   */
  send(chatId, msg) {
    const c = this.get(chatId);
    const s = this.#ensureSession(c);
    const parts = [];
    const lessons = this.app.lessons.list();
    const summary = this.app.progress.summary(lessons);
    const lesson = c.lessonId ? this.app.lessons.get(c.lessonId) : null;
    if (c.needsPreamble) {
      parts.push(buildPreamble({ workspace: this.app.workspace, chatId, lesson, lessons, summary }));
      c.needsPreamble = false;
      c.needsResumeNote = false;
    } else if (c.needsResumeNote) {
      parts.push(buildResumeNote({ summary, lesson }));
      c.needsResumeNote = false;
    }
    if (c.queued.length) {
      parts.push(c.queued.join('\n'));
      c.queued = [];
    }
    if (msg.text) parts.push(msg.text);
    if (!msg.isEvent) this.record(chatId, { t: 'user', text: msg.display ?? msg.text });
    c.lastSent = msg;
    s.send(parts.join('\n\n'));
  }

  handleEvent(chatId, ev) {
    const c = this.get(chatId);
    const { text, trigger } = formatEvent(ev, { autoReact: this.app.store.getSettings().autoReact !== false, lessonFirst: c.kind === 'lesson' });
    if (ev.source === 'chat' && ev.id) this.app.store.appendChat(chatId, { t: 'widget_answer', id: ev.id, event: ev });
    if (ev.widget !== 'section' && ev.widget !== 'flow' && ev.widget !== 'diagram') {
      this.record(chatId, { t: 'event', text: text.split('\n')[0].replace(/^\[event\]\s*/, ''), trigger, widget: ev.widget, isCorrect: ev.isCorrect });
    }
    if (trigger) this.send(chatId, { text, isEvent: true });
    else {
      c.queued.push(text);
      if (c.queued.length > 30) c.queued.splice(0, c.queued.length - 30);
    }
  }

  async stop(chatId) {
    const c = this.chats.get(chatId);
    if (c?.session?.busy) await c.session.interrupt();
  }

  reset(chatId) {
    const c = this.chats.get(chatId);
    if (c?.session) {
      c.stopping = true;
      c.session.kill();
      c.session = null;
      c.initReported = false;
    }
    if (c) c.queued = [];
    this.app.store.setSessionId(chatId, null);
    this.app.store.archiveChat(chatId);
  }

  // Settings changed: restart idle sessions lazily so the new model/effort applies.
  restartAll() {
    for (const c of this.chats.values()) {
      if (c.session?.alive && !c.session.busy) {
        c.stopping = true;
        c.session.kill();
        c.session = null;
        c.initReported = false;
      }
    }
  }

  shutdown() {
    for (const c of this.chats.values()) {
      if (c.session) {
        c.stopping = true;
        c.session.kill();
      }
    }
  }
}

function rel(p, workspace) {
  if (!p) return '';
  const r = path.relative(workspace, p);
  return r && !r.startsWith('..') ? r.replace(/\\/g, '/') : p;
}

function toolSummary(name, input = {}, workspace) {
  switch (name) {
    case 'Read': return `Read ${rel(input.file_path, workspace)}`;
    case 'Write': return `Wrote ${rel(input.file_path, workspace)}`;
    case 'Edit': return `Edited ${rel(input.file_path, workspace)}`;
    case 'Glob': return `Searched files ${input.pattern || ''}`;
    case 'Grep': return `Searched for ${JSON.stringify(input.pattern || '')}`;
    case 'WebSearch': return `Web search: ${input.query || ''}`;
    case 'WebFetch': return `Fetched ${input.url || ''}`;
    default: return name;
  }
}

function describeError(r, rateLimit) {
  const text = r.text || '';
  const limited = r.apiErrorStatus === 429 || /usage limit|rate limit|limit reached|out of extra usage/i.test(text) || rateLimit?.status === 'rejected';
  if (limited) {
    const reset = rateLimit?.resetsAt ? new Date(rateLimit.resetsAt * 1000).toLocaleString() : null;
    return `Usage limit reached for your Claude plan${reset ? ` — resets ${reset}` : ''}. The tutor will work again after the reset. (No API charges are made.)`;
  }
  if (r.permissionDenials?.length) return `A tool call was blocked: ${r.permissionDenials.map((d) => d.tool_name).join(', ')}. ${text}`.trim();
  return `The tutor hit an error (${r.subtype || 'error'}${r.apiErrorStatus ? `, HTTP ${r.apiErrorStatus}` : ''}). ${text}`.trim();
}
