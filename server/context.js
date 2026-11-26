// Builds the context preamble sent with the first message of a new tutor session,
// so the agent does not spend turns reading workspace files.
import fs from 'node:fs';
import path from 'node:path';

const MAX_FILE = 6000;
const MAX_LESSON = 14000;

function readCapped(file, max = MAX_FILE) {
  try {
    const s = fs.readFileSync(file, 'utf8');
    return s.length > max ? s.slice(0, max) + '\n…[truncated; Read the file for the rest]' : s;
  } catch {
    return null;
  }
}

export function learningRecordDigest(workspace) {
  const dir = path.join(workspace, 'learning-records');
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /^\d{4}-.*\.md$/i.test(f)).sort();
  } catch {
    return [];
  }
  return files.map((f) => {
    const raw = fs.readFileSync(path.join(dir, f), 'utf8');
    const superseded = /status:\s*superseded/i.test(raw);
    const body = raw.replace(/^---[\s\S]*?---\s*/, '');
    const title = body.match(/^#\s+(.+)$/m)?.[1]?.trim() || f;
    const para = body.replace(/^#.*$/m, '').trim().split(/\n\s*\n/)[0]?.replace(/\s+/g, ' ') || '';
    return { file: f, title, gist: para.slice(0, 280), superseded };
  });
}

export function progressText(summary) {
  const lines = [];
  for (const o of summary.objectives) {
    const last = o.last ? `, last: ${o.last.result}` : '';
    const due = o.isDue ? ', DUE for review' : o.due ? `, next review ${o.due.slice(0, 10)}` : '';
    lines.push(`- ${o.id} (${o.lesson || '?'}): mastery ${o.mastery}/3, ${o.attempts} attempts${last}${due}`);
  }
  if (summary.recentMistakes.length) {
    lines.push('Recent mistakes:');
    for (const m of summary.recentMistakes.slice(0, 5)) lines.push(`- ${m.objective}: ${m.result}${m.note ? ' — ' + m.note : ''}`);
  }
  return lines.join('\n') || '(no progress recorded yet)';
}

export function buildPreamble({ workspace, chatId, lesson, lessons, summary }) {
  const parts = [];
  const add = (title, body) => body && parts.push(`## ${title}\n${body.trim()}`);

  add('MISSION.md', readCapped(path.join(workspace, 'MISSION.md')) || '(missing: ask the learner why they are learning this before teaching much)');
  add('NOTES.md (learner preferences)', readCapped(path.join(workspace, 'NOTES.md')));
  add('GLOSSARY.md (use these terms)', readCapped(path.join(workspace, 'GLOSSARY.md')));

  const lr = learningRecordDigest(workspace);
  add('Learning records (digest)', lr.length
    ? lr.map((r) => `- ${r.file}${r.superseded ? ' [superseded]' : ''}: ${r.title} — ${r.gist}`).join('\n')
    : '(none yet)');

  add('Progress (.tutor/progress.json)', progressText(summary));

  add('Lessons in this workspace', lessons.map((l) => `- ${l.id}: ${l.title}${l.objectives.length ? ` [objectives: ${l.objectives.map((o) => o.id).join(', ')}]` : ''}`).join('\n') || '(none yet)');

  if (lesson) {
    const objs = lesson.objectives.map((o) => `- ${o.id}: ${o.text}`).join('\n') || '(no lesson-meta objectives; infer them from the content)';
    const secs = lesson.sections.map((s) => `- #${s.id}: ${s.title}${s.objective ? ` (objective ${s.objective})` : ''}`).join('\n');
    const text = lesson.text.length > MAX_LESSON ? lesson.text.slice(0, MAX_LESSON) + '\n…[truncated; Read lessons/' + lesson.file + ' for the rest]' : lesson.text;
    add(`Current lesson: ${lesson.id} — ${lesson.title}`, [
      `File: lessons/${lesson.file}`,
      `Objectives:\n${objs}`,
      secs ? `Sections (use with show_section):\n${secs}` : '',
      lesson.primarySource ? `Primary source: ${JSON.stringify(lesson.primarySource)}` : '',
      `Lesson text:\n${text}`,
    ].filter(Boolean).join('\n\n'));
  } else if (chatId === '_review') {
    add('Mode', 'Spaced-repetition review session. Quiz the learner on the objectives that are DUE (interleave them; do not re-teach first). Use show_widget for retrieval questions, then record_evidence for each.');
  } else {
    add('Mode', 'General tutor chat (no lesson open). Help the learner decide what to do next, answer questions, or run a review.');
  }

  return `<tutor-context generated="${new Date().toISOString()}">\nThis context was assembled by the tutor app. It reflects the workspace at session start.\n\n${parts.join('\n\n')}\n</tutor-context>`;
}

export function buildResumeNote({ summary, lesson }) {
  return `<tutor-context-update generated="${new Date().toISOString()}">\nThe tutor app restarted and resumed this session. Current progress:\n${progressText(summary)}${lesson ? `\nOpen lesson: ${lesson.id}` : ''}\n</tutor-context-update>`;
}
