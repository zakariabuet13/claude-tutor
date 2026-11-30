// Lesson discovery: scans <workspace>/lessons/*.html, parses <title>, lesson-meta JSON and sections.
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';

export class Lessons extends EventEmitter {
  constructor(workspace) {
    super();
    this.dir = path.join(workspace, 'lessons');
    this.cache = new Map(); // file -> { mtimeMs, lesson }
    this.watcher = null;
  }

  list() {
    let files = [];
    try {
      files = fs.readdirSync(this.dir).filter((f) => f.toLowerCase().endsWith('.html')).sort();
    } catch {
      return [];
    }
    return files.map((f) => this.#load(f)).filter(Boolean).map(({ text, ...rest }) => rest);
  }

  get(id) {
    const file = `${String(id).replace(/\.html$/i, '')}.html`;
    if (file.includes('/') || file.includes('\\')) return null;
    return this.#load(file);
  }

  #load(file) {
    const full = path.join(this.dir, file);
    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      return null;
    }
    const hit = this.cache.get(file);
    if (hit && hit.mtimeMs === stat.mtimeMs) return hit.lesson;
    const html = fs.readFileSync(full, 'utf8');
    const lesson = parseLesson(file, html);
    this.cache.set(file, { mtimeMs: stat.mtimeMs, lesson });
    return lesson;
  }

  watch() {
    if (this.watcher) return;
    let timer = null;
    const fire = () => {
      clearTimeout(timer);
      timer = setTimeout(() => this.emit('change', this.list()), 300);
    };
    const start = () => {
      try {
        this.watcher = fs.watch(this.dir, fire);
        this.watcher.on('error', () => {});
      } catch {
        // lessons/ does not exist yet: poll until it does.
        setTimeout(start, 3000).unref();
        return;
      }
      fire();
    };
    start();
  }

  close() {
    this.watcher?.close();
  }
}

// Roadmap pages are any reference/*roadmap*.html in the workspace.
export function listRoadmaps(workspace) {
  const dir = path.join(workspace, 'reference');
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /roadmap.*\.html$/i.test(f)).sort();
  } catch {
    return [];
  }
  return files.map((file) => {
    const html = fs.readFileSync(path.join(dir, file), 'utf8');
    return { file, title: decode((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || file).trim()) };
  });
}

export function parseLesson(file, html) {
  const id = file.replace(/\.html$/i, '');
  const title = decode((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || id).trim());
  let meta = {};
  const metaSrc = html.match(/<script[^>]*id=["']lesson-meta["'][^>]*>([\s\S]*?)<\/script>/i)?.[1];
  if (metaSrc) {
    try { meta = JSON.parse(metaSrc); } catch { meta = { parseError: true }; }
  }
  const objectives = (meta.objectives || []).map((o, i) =>
    typeof o === 'string' ? { id: `${id}#${i + 1}`, text: o } : { id: o.id || `${id}#${i + 1}`, text: o.text || '' });

  const sections = [];
  const re = /<section\b([^>]*)>([\s\S]*?)(?=<section\b|<\/main>|<\/body>|$)/gi;
  let m;
  while ((m = re.exec(html))) {
    const attrs = m[1];
    const sid = attrs.match(/\bid=["']([^"']+)["']/)?.[1];
    if (!sid) continue;
    const heading = m[2].match(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/i)?.[1];
    sections.push({
      id: sid,
      title: heading ? decode(stripTags(heading)).trim() : sid,
      objective: attrs.match(/\bdata-objective=["']([^"']+)["']/)?.[1] || null,
    });
  }

  return {
    id,
    file,
    title,
    number: Number(id.match(/^(\d+)/)?.[1] || 0),
    objectives,
    prerequisites: meta.prerequisites || [],
    primarySource: meta.primarySource || null,
    summary: meta.summary || '',
    sections,
    interactive: !!metaSrc,
    text: lessonText(html),
  };
}

// Plain text for the context preamble. Keeps widget JSON (quiz content matters to the tutor).
function lessonText(html) {
  let body = html.match(/<body[^>]*>([\s\S]*)<\/body>/i)?.[1] || html;
  body = body
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script(?![^>]*application\/json)[\s\S]*?<\/script>/gi, '')
    .replace(/<script[^>]*id=["']lesson-meta["'][\s\S]*?<\/script>/gi, '')
    .replace(/<section\b[^>]*\bid=["']([^"']+)["'][^>]*>/gi, '\n\n[section #$1]\n')
    .replace(/<(t-[a-z-]+)\b([^>]*)>/gi, (_, tag, attrs) => {
      const wid = attrs.match(/\bid=["']([^"']+)["']/);
      return `\n[${tag}${wid ? ' #' + wid[1] : ''}] `;
    })
    .replace(/<\/(p|div|h[1-6]|li|tr|pre|blockquote)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n');
  return decode(stripTags(body)).replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim();
}

function stripTags(s) {
  return s.replace(/<[^>]+>/g, '');
}

function decode(s) {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}
