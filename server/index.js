// Tutor app server: static UI, workspace files, WebSocket chat bridge, internal tool API.
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Store } from './store.js';
import { Progress } from './progress.js';
import { Lessons, listRoadmaps } from './lessons.js';
import { ChatManager } from './chats.js';
import { allowedHost, gate, hasKey, isLocal, lanAddresses, loadKey } from './lan.js';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NM = path.join(APP_ROOT, 'node_modules');
export const SKILL_DIR = process.env.TUTOR_SKILL_DIR || path.join(os.homedir(), '.claude', 'skills', 'tutor');
const TEACH_DIR = path.join(path.dirname(SKILL_DIR), 'teach');

// App-owned rule appended after the persona: the lesson pane leads, the tutor is on call.
const LESSON_FIRST_RULES = `

<app-rules>
# Lesson-first mode (overrides "The teaching loop" above in lesson chats)

The lesson pane is the learner's primary source. They read it and answer its questions at their own pace; you are on call, not leading. (The learner may have moved the chat to either side of the screen.)

**When you step in.** Only when (a) an \`[event]\` reports a wrong or partial answer, or submitted work to grade, (b) the learner asks you something, or (c) the learner explicitly asks for a guided walkthrough (for example "Teach me this"). Only in case (c) run the full teaching loop and move from section to section.

**Stay on that one concept.** After a wrong answer: name the likely misconception, re-explain the idea a new way, then verify with a fresh question on the same concept (\`show_widget\`). If they answer correctly you may ask one more question to confirm it is solid (two or three verification questions at most). If they miss again, re-explain and try again; after two misses, step back to the prerequisite. When they ask a question: answer it, optionally check it with one question, and that is all.

**Then stop.** Once the concept is confirmed: say what they got right, \`record_evidence\`, and close with one short line handing back to the lesson (for example "Nice. Carry on with the lesson when you are ready."). End your turn there.

**Never move ahead on your own.** Do not explain later sections, do not start the next concept, do not \`show_section\` a section the learner has not reached (pointing at the section under discussion is fine), and do not set a challenge unless asked. Correct answers in the lesson need no reply; they arrive batched with the learner's next message.
</app-rules>`;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
};

// Fixed browser-vendor files (no build step).
const VENDOR = {
  'marked.esm.js': path.join(NM, 'marked', 'lib', 'marked.esm.js'),
  'purify.min.js': path.join(NM, 'dompurify', 'dist', 'purify.min.js'),
  'hljs/highlight.min.js': path.join(NM, '@highlightjs', 'cdn-assets', 'highlight.min.js'),
  'mermaid.min.js': path.join(NM, 'mermaid', 'dist', 'mermaid.min.js'),
};

const HLJS_LANGS = path.join(NM, '@highlightjs', 'cdn-assets', 'languages');
const EXTRA_LANGS = ['http', 'dns', 'nginx', 'apache', 'powershell', 'dos', 'x86asm']; // keep in sync with widgets.js

// Files copied into <workspace>/assets/tutor/ so lessons also work standalone (file://).
const WIDGET_SYNC = [
  ['widgets.js', path.join(APP_ROOT, 'widgets', 'widgets.js')],
  ['widgets.css', path.join(APP_ROOT, 'widgets', 'widgets.css')],
  ['lesson.css', path.join(APP_ROOT, 'widgets', 'lesson.css')],
  ['vendor/mermaid.min.js', VENDOR['mermaid.min.js']],
  ['vendor/highlight.min.js', VENDOR['hljs/highlight.min.js']],
  ...EXTRA_LANGS.map((l) => [`vendor/lang/${l}.min.js`, path.join(HLJS_LANGS, `${l}.min.js`)]),
];

export function syncWidgets(workspace) {
  const dest = path.join(workspace, 'assets', 'tutor');
  let copied = 0;
  for (const [name, src] of WIDGET_SYNC) {
    const target = path.join(dest, name);
    const a = fs.readFileSync(src);
    let b = null;
    try { b = fs.readFileSync(target); } catch {}
    if (b && a.equals(b)) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, a);
    copied++;
  }
  return copied;
}

// Windows lets 127.0.0.1 and 0.0.0.0 listeners share a port, so EADDRINUSE alone is not enough.
const answers = (port) => new Promise((resolve) => {
  const socket = net.connect({ port, host: '127.0.0.1' });
  const done = (busy) => { socket.destroy(); resolve(busy); };
  socket.setTimeout(500, () => done(false));
  socket.once('connect', () => done(true));
  socket.once('error', () => done(false));
});

export async function startServer({ workspace, port = 0, lan = false, log = console.log }) {
  workspace = path.resolve(workspace);
  const store = new Store(workspace);
  store.ensure();
  const key = lan ? loadKey(store) : null;
  const progress = new Progress(store);
  const lessons = new Lessons(workspace);
  const token = crypto.randomBytes(24).toString('hex');
  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tutor-app-'));

  try {
    const n = syncWidgets(workspace);
    if (n) log(`Synced ${n} widget file(s) into assets/tutor/`);
  } catch (err) {
    log(`Widget sync failed: ${err.message}`);
  }

  // System-prompt files are composed fresh for each session start, so skill edits apply
  // without restarting the app. The skill and /teach files are inlined because the tutor's
  // file tools are confined to the workspace.
  const readSkill = (dir, f) => {
    try { return fs.readFileSync(path.join(dir, f), 'utf8').replace(/^---[\s\S]*?---\s*/, ''); } catch { return null; }
  };
  const attach = (dir, f) => {
    const body = readSkill(dir, f);
    return body ? `\n\n<appended file="${path.basename(dir)}/${f}">\n${body.trim()}\n</appended>` : '';
  };
  const files = {
    mcpServer: path.join(APP_ROOT, 'server', 'mcp-tutor.js'),
    persona() {
      let body = readSkill(SKILL_DIR, 'TUTOR-PERSONA.md');
      if (!body) {
        log(`WARNING: ${path.join(SKILL_DIR, 'TUTOR-PERSONA.md')} not found; using a minimal fallback persona.`);
        body = 'You are a patient, Socratic tutor. Teach in small chunks, ask retrieval questions, and let the learner attempt before you explain. Use the mcp__tutor__ tools to show widgets and record evidence.';
      }
      body += LESSON_FIRST_RULES + attach(SKILL_DIR, 'WIDGETS.md') + attach(TEACH_DIR, 'LEARNING-RECORD-FORMAT.md') + attach(TEACH_DIR, 'GLOSSARY-FORMAT.md');
      const f = path.join(runDir, 'persona.md');
      fs.writeFileSync(f, body, 'utf8');
      return f;
    },
    authorPrompt() {
      const body = [
        '# Lesson authoring mode (Tutor app)',
        'You are running inside the Tutor app, in its lesson-authoring chat; the learner is watching. Follow the /tutor skill (appended below, with the /teach files it links to) to author the next lesson in this workspace. You have no shell: skip the "open the app" step, the app shows new lessons automatically. Keep chat messages short: say what you are researching and what you decided. If the mission is missing or vague, interview the learner first.',
        attach(SKILL_DIR, 'SKILL.md'),
        attach(SKILL_DIR, 'LESSON-FORMAT.md'),
        attach(SKILL_DIR, 'WIDGETS.md'),
        attach(TEACH_DIR, 'SKILL.md'),
        attach(TEACH_DIR, 'MISSION-FORMAT.md'),
        attach(TEACH_DIR, 'RESOURCES-FORMAT.md'),
        attach(TEACH_DIR, 'GLOSSARY-FORMAT.md'),
        attach(TEACH_DIR, 'LEARNING-RECORD-FORMAT.md'),
      ].join('');
      const f = path.join(runDir, 'author-prompt.md');
      fs.writeFileSync(f, body, 'utf8');
      return f;
    },
  };

  const sockets = new Set();
  const broadcast = (msg) => {
    const data = JSON.stringify(msg);
    for (const ws of sockets) if (ws.readyState === 1) ws.send(data);
  };

  const app = { workspace, store, progress, lessons, broadcast, runDir, token, files, port: 0, log };
  const chats = new ChatManager(app);

  const snapshot = () => {
    const list = lessons.list();
    return {
      type: 'state',
      workspace,
      workspaceName: path.basename(workspace),
      lessons: list,
      roadmaps: listRoadmaps(workspace),
      progress: progress.summary(list),
      settings: store.getSettings(),
      rateLimit: chats.rateLimit,
      skillFound: fs.existsSync(path.join(SKILL_DIR, 'TUTOR-PERSONA.md')),
    };
  };

  lessons.on('change', (list) => broadcast({ type: 'lessons', lessons: list, progress: progress.summary(list) }));
  lessons.watch();

  const pushProgress = () => broadcast({ type: 'progress', progress: progress.summary(lessons.list()) });

  // ---------- internal tool API (called by mcp-tutor.js) ----------
  async function handleTool({ chatId, tool, args = {} }) {
    const c = chats.get(chatId);
    switch (tool) {
      case 'show_section': {
        const lessonId = String(args.lesson || c.lessonId || '').replace(/\.html$/i, '');
        const lesson = lessons.get(lessonId);
        if (!lesson) throw new Error(`No lesson "${lessonId}". Lessons: ${lessons.list().map((l) => l.id).join(', ')}`);
        const sec = lesson.sections.find((s) => s.id === args.sectionId);
        if (!sec) throw new Error(`Lesson ${lessonId} has no section #${args.sectionId}. Sections: ${lesson.sections.map((s) => s.id).join(', ') || '(none)'}`);
        broadcast({ type: 'show_section', chatId, lessonId, sectionId: sec.id });
        chats.record(chatId, { t: 'section', lessonId, sectionId: sec.id, title: sec.title });
        return `Showing section #${sec.id} ("${sec.title}") of ${lessonId}.`;
      }
      case 'show_widget': {
        const id = String(args.id || `w-${Date.now().toString(36)}`);
        const spec = args.spec || {};
        chats.record(chatId, { t: 'widget', id, widgetType: args.type, spec });
        return `Displayed ${args.type} widget (id "${id}"). Wait for the learner: their response will arrive as an "[event]" message. Do not reveal the answer now.`;
      }
      case 'record_evidence': {
        const r = progress.recordEvidence({ ...args, lessonId: c.lessonId });
        chats.record(chatId, { t: 'progress', text: `Evidence: ${args.objective} — ${args.result}${args.note ? ` (${args.note})` : ''}` });
        pushProgress();
        return r;
      }
      case 'set_mastery': {
        const r = progress.setMastery({ ...args, lessonId: c.lessonId });
        chats.record(chatId, { t: 'progress', text: `Mastery: ${args.objective} → ${r.mastery}/3` });
        pushProgress();
        return r;
      }
      case 'schedule_review': {
        const r = progress.scheduleReview({ ...args, lessonId: c.lessonId });
        pushProgress();
        return r;
      }
      case 'get_progress':
        return progress.summary(lessons.list());
      default:
        throw new Error(`unknown tool ${tool}`);
    }
  }

  // ---------- HTTP ----------
  const sendFile = (res, file, { noCache = false } = {}) => {
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) return notFound(res);
      res.writeHead(200, {
        'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'content-length': st.size,
        'cache-control': noCache ? 'no-cache' : 'max-age=300',
        'x-content-type-options': 'nosniff',
      });
      fs.createReadStream(file).pipe(res);
    });
  };
  const notFound = (res) => { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found'); };
  const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

  // Resolve a URL path under a root directory, refusing traversal.
  const under = (root, rest) => {
    let decoded;
    try { decoded = decodeURIComponent(rest); } catch { return null; }
    const p = path.resolve(root, '.' + path.sep + decoded);
    return p === root || p.startsWith(root + path.sep) ? p : null;
  };

  const server = http.createServer(async (req, res) => {
    if (!allowedHost(req.headers.host, lan)) return json(res, 403, { error: 'bad host' });
    // A malformed request target must not crash the server (anyone on the LAN can send one).
    let p;
    try { p = new URL(`http://tutor${req.url}`).pathname; } catch { return json(res, 400, { error: 'bad request' }); }

    if (p === '/internal/tool' && !isLocal(req)) return json(res, 403, { error: 'local only' });
    const access = gate(req, { key, port: app.port });
    if (access.action === 'set-cookie') {
      res.writeHead(302, { location: access.location, 'set-cookie': access.cookie, 'cache-control': 'no-store' });
      return res.end();
    }
    if (access.action === 'deny') {
      res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('Access key required: open the LAN link printed by tutor --lan.');
    }

    if (p === '/internal/tool' && req.method === 'POST') {
      const given = String(req.headers['x-tutor-token'] || '');
      if (given.length !== token.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(token))) {
        return json(res, 401, { error: 'bad token' });
      }
      let body = '';
      req.on('data', (d) => { body += d; if (body.length > 2e6) req.destroy(); });
      req.on('end', async () => {
        try {
          const result = await handleTool(JSON.parse(body));
          json(res, 200, { result });
        } catch (err) {
          json(res, 200, { error: err.message });
        }
      });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'method not allowed' });

    if (p === '/') { res.writeHead(302, { location: '/app/' }); return res.end(); }
    if (p === '/api/health') return json(res, 200, { ok: true, app: 'tutor', workspace, pid: process.pid });
    if (p === '/app' ) { res.writeHead(302, { location: '/app/' }); return res.end(); }
    if (p.startsWith('/app/')) {
      const f = under(path.join(APP_ROOT, 'public'), p.slice(5) || 'index.html');
      return f ? sendFile(res, fs.existsSync(f) && fs.statSync(f).isDirectory() ? path.join(f, 'index.html') : f, { noCache: true }) : notFound(res);
    }
    if (p.startsWith('/vendor/')) {
      const f = VENDOR[p.slice(8)];
      return f ? sendFile(res, f) : notFound(res);
    }
    if (p.startsWith('/widgets/')) {
      const rest = p.slice(9);
      if (rest === 'vendor/mermaid.min.js') return sendFile(res, VENDOR['mermaid.min.js']);
      if (rest === 'vendor/highlight.min.js') return sendFile(res, VENDOR['hljs/highlight.min.js']);
      const lang = rest.match(/^vendor\/lang\/([a-z0-9-]+)\.min\.js$/);
      if (lang) return EXTRA_LANGS.includes(lang[1]) ? sendFile(res, path.join(HLJS_LANGS, `${lang[1]}.min.js`)) : notFound(res);
      const f = under(path.join(APP_ROOT, 'widgets'), rest);
      return f ? sendFile(res, f, { noCache: true }) : notFound(res);
    }
    if (p.startsWith('/ws/')) {
      const f = under(workspace, p.slice(4));
      const top = f ? path.relative(workspace, f).split(path.sep)[0] : null;
      if (!['lessons', 'assets', 'reference'].includes(top)) return notFound(res);
      return sendFile(res, f, { noCache: true });
    }
    notFound(res);
  });

  // ---------- WebSocket ----------
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    let originOk = false;
    let pathOk = false;
    try {
      const origin = new URL(req.headers.origin || '');
      originOk = allowedHost(origin.host, lan) && origin.port === String(app.port);
      pathOk = new URL(`http://tutor${req.url}`).pathname === '/socket';
    } catch {}
    const keyOk = isLocal(req) || hasKey(req, key, app.port);
    if (!allowedHost(req.headers.host, lan) || !originOk || !pathOk || !keyOk) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws));
  });

  wss.on('connection', (ws) => {
    sockets.add(ws);
    ws.on('close', () => sockets.delete(ws));
    ws.send(JSON.stringify(snapshot()));
    ws.on('message', async (data) => {
      let m;
      try { m = JSON.parse(data.toString()); } catch { return; }
      const reply = (obj) => ws.readyState === 1 && ws.send(JSON.stringify(obj));
      try {
        switch (m.type) {
          case 'open_chat':
            reply({ type: 'history', chatId: m.chatId, entries: chats.history(m.chatId), status: chats.open(m.chatId) });
            break;
          case 'send':
            if (typeof m.text === 'string' && m.text.trim()) chats.send(m.chatId, { text: m.text, display: m.display });
            break;
          case 'event': {
            const ev = m.event;
            if (!ev || typeof ev !== 'object') break;
            // Save first: the answer must survive even if the tutor session fails to start.
            if (ev.source === 'lesson' && lessons.get(ev.lessonId)) store.saveLessonAnswer(ev.lessonId, ev);
            chats.handleEvent(m.chatId, ev);
            break;
          }
          case 'lesson_state':
            reply({ type: 'lesson_state', lessonId: m.lessonId, answers: store.getLessonAnswers(m.lessonId) });
            break;
          case 'stop':
            await chats.stop(m.chatId);
            break;
          case 'reset_chat':
            chats.reset(m.chatId);
            reply({ type: 'history', chatId: m.chatId, entries: [], status: chats.open(m.chatId) });
            break;
          case 'settings': {
            const allowed = {};
            for (const k of ['model', 'effort', 'authorModel', 'autoReact']) if (k in (m.settings || {})) allowed[k] = m.settings[k];
            const next = store.setSettings(allowed);
            chats.restartAll();
            broadcast({ type: 'settings', settings: next });
            break;
          }
          case 'author_next': {
            chats.reset('_author');
            const request = String(m.request || '').trim();
            reply({ type: 'history', chatId: '_author', entries: [], status: chats.open('_author') });
            chats.send('_author', {
              text: request
                ? `Author the next lesson. The learner asked for: ${request}`
                : 'Author the next lesson for me, following the /tutor skill. Pick the topic from my mission, learning records and progress (zone of proximal development).',
              display: request ? `Next lesson: ${request}` : 'Author the next lesson',
            });
            break;
          }
          case 'refresh':
            reply(snapshot());
            break;
          default:
            break;
        }
      } catch (err) {
        reply({ type: 'error', chatId: m.chatId, message: err.message });
      }
    });
  });

  const host = lan ? '0.0.0.0' : '127.0.0.1';
  const listen = (n) => new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(n, host, () => { server.off('error', reject); resolve(); });
  });
  const pickFree = () => {
    log(`Port ${port} busy; picking a free one.`);
    return listen(0);
  };
  if (port !== 0 && await answers(port)) await pickFree();
  else {
    await listen(port).catch((err) => {
      if (err.code !== 'EADDRINUSE' || port === 0) throw err;
      return pickFree();
    });
  }
  app.port = server.address().port;
  const url = `http://127.0.0.1:${app.port}/app/`;
  const lanUrls = lan ? lanAddresses().map((ip) => `http://${ip}:${app.port}/app/?key=${key}`) : [];
  store.writeJSON('server.json', { port: app.port, pid: process.pid, url, lan, lanUrls, startedAt: new Date().toISOString() });

  const close = () => {
    chats.shutdown();
    lessons.close();
    try { fs.rmSync(runDir, { recursive: true, force: true }); } catch {}
    try {
      const s = store.readJSON('server.json', {});
      if (s.pid === process.pid) fs.rmSync(store.file('server.json'), { force: true });
    } catch {}
    server.close();
  };

  return { url, lanUrls, port: app.port, token, close, chats, server };
}
