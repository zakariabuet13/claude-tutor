// Per-workspace state under <workspace>/.tutor/ (created lazily).
import fs from 'node:fs';
import path from 'node:path';

const RESTORABLE = new Set(['quiz', 'order', 'fill', 'challenge', 'reveal']);

export class Store {
  constructor(workspace) {
    this.workspace = workspace;
    this.dir = path.join(workspace, '.tutor');
    this.chatsDir = path.join(this.dir, 'chats');
  }

  ensure() {
    fs.mkdirSync(this.chatsDir, { recursive: true });
  }

  file(name) {
    return path.join(this.dir, name);
  }

  readJSON(name, fallback) {
    try {
      return JSON.parse(fs.readFileSync(this.file(name), 'utf8'));
    } catch {
      return structuredClone(fallback);
    }
  }

  // Atomic write: temp file + rename, UTF-8 without BOM.
  writeJSON(name, data) {
    this.ensure();
    const target = this.file(name);
    const tmp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, target);
  }

  // sessions.json: { [chatId]: { sessionId, updatedAt } }
  getSessionId(chatId) {
    return this.readJSON('sessions.json', {})[chatId]?.sessionId || null;
  }

  setSessionId(chatId, sessionId) {
    const all = this.readJSON('sessions.json', {});
    if (sessionId) all[chatId] = { sessionId, updatedAt: new Date().toISOString() };
    else delete all[chatId];
    this.writeJSON('sessions.json', all);
  }

  getSettings() {
    return { model: 'sonnet', effort: '', autoReact: true, ...this.readJSON('settings.json', {}) };
  }

  setSettings(patch) {
    const next = { ...this.getSettings(), ...patch };
    this.writeJSON('settings.json', next);
    return next;
  }

  // lesson-answers.json: { [lessonId]: { [widgetKey]: event } }. Kept apart from chats so
  // "New chat" does not wipe what the learner answered in the lesson.
  getLessonAnswers(lessonId) {
    return Object.values(this.readJSON('lesson-answers.json', {})[lessonId] || {});
  }

  saveLessonAnswer(lessonId, ev) {
    // View-only events (sections, flows, diagrams) carry nothing to restore.
    if (!ev.key || !RESTORABLE.has(ev.widget)) return;
    const all = this.readJSON('lesson-answers.json', {});
    const lesson = (all[lessonId] ||= {});
    if (ev.widget === 'reveal') {
      // One event per rated card; card 1 starts a new run.
      const ratings = ev.card === 1 ? [] : lesson[ev.key]?.ratings || [];
      ratings[ev.card - 1] = ev.rating;
      lesson[ev.key] = { ...ev, ratings };
    } else lesson[ev.key] = ev;
    this.writeJSON('lesson-answers.json', all);
  }

  chatFile(chatId) {
    return path.join(this.chatsDir, `${safeId(chatId)}.jsonl`);
  }

  appendChat(chatId, entry) {
    this.ensure();
    fs.appendFileSync(this.chatFile(chatId), JSON.stringify({ ts: Date.now(), ...entry }) + '\n', 'utf8');
  }

  readChat(chatId) {
    let raw;
    try {
      raw = fs.readFileSync(this.chatFile(chatId), 'utf8');
    } catch {
      return [];
    }
    const out = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try { out.push(JSON.parse(line)); } catch { /* skip torn line */ }
    }
    return out;
  }

  // Keep the old transcript for reference instead of deleting it.
  archiveChat(chatId) {
    const f = this.chatFile(chatId);
    if (fs.existsSync(f)) fs.renameSync(f, f.replace(/\.jsonl$/, `.${Date.now()}.archived.jsonl`));
  }
}

export function safeId(id) {
  return String(id).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120);
}
