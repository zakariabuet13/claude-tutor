import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/store.js';
import { Progress, sm2 } from '../server/progress.js';
import { parseLesson } from '../server/lessons.js';
import { formatEvent } from '../server/events.js';
import { childEnv } from '../server/claude-session.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tutor-test-'));

test('sm2: wrong resets to 1 day, correct grows the interval', () => {
  let s = sm2(null, 5);
  assert.equal(s.interval, 1);
  s = sm2(s, 5);
  assert.equal(s.interval, 6);
  s = sm2(s, 5);
  assert.ok(s.interval > 6);
  s = sm2(s, 1);
  assert.equal(s.interval, 1);
  assert.equal(s.reps, 0);
  assert.ok(s.ease >= 1.3);
});

test('progress: evidence, mastery, due and mistakes', () => {
  const p = new Progress(new Store(tmp()));
  p.recordEvidence({ objective: 'a', result: 'wrong', note: 'mixed up hellos', lessonId: 'l1' });
  p.setMastery({ objective: 'a', level: 7 });
  p.scheduleReview({ objective: 'b', dueInDays: 0 });
  const s = p.summary([{ id: 'l1', objectives: [{ id: 'a', text: 'A' }, { id: 'c', text: 'C' }] }]);
  const a = s.objectives.find((o) => o.id === 'a');
  assert.equal(a.mastery, 3);
  assert.equal(a.attempts, 1);
  assert.equal(a.lesson, 'l1');
  assert.ok(s.objectives.find((o) => o.id === 'c'));
  assert.deepEqual(s.dueForReview, ['b']);
  assert.equal(s.recentMistakes[0].note, 'mixed up hellos');
  assert.throws(() => p.recordEvidence({ objective: 'a', result: 'meh' }));
});

test('parseLesson: meta, sections and text', () => {
  const html = fs.readFileSync('D:/Learning/cybersecurity/lessons/0001-tls-handshake.html', 'utf8');
  const l = parseLesson('0001-tls-handshake.html', html);
  assert.equal(l.number, 1);
  assert.equal(l.objectives.length, 3);
  assert.ok(l.sections.some((s) => s.id === 'keys' && s.objective === 'tls13-handshake-order'));
  assert.ok(l.text.includes('[t-quiz #q-observer]'));
  assert.ok(!l.text.includes('lesson-meta'));
  for (const s of l.sections) if (s.objective) assert.ok(l.objectives.some((o) => o.id === s.objective), s.objective);
});

test('formatEvent: lesson-first reminder only on triggered events in lesson chats', () => {
  const base = { widget: 'quiz', id: 'q1', question: 'Q', chosenText: 'B', correctText: 'D' };
  const wrong = formatEvent({ ...base, source: 'lesson', isCorrect: false }, { lessonFirst: true });
  assert.match(wrong.text, /\n\(Lesson-first: address only this concept/);
  assert.match(formatEvent({ ...base, source: 'chat', isCorrect: true }, { lessonFirst: true }).text, /hand back to the lesson/);
  assert.doesNotMatch(formatEvent({ ...base, source: 'lesson', isCorrect: true }, { lessonFirst: true }).text, /Lesson-first/);
  assert.doesNotMatch(formatEvent({ ...base, source: 'chat', isCorrect: true }).text, /Lesson-first/);
});

test('formatEvent: wrong lesson answers trigger, correct ones queue, chat widgets always trigger', () => {
  const base = { widget: 'quiz', id: 'q1', question: 'Q', chosenText: 'B', correctText: 'D' };
  assert.equal(formatEvent({ ...base, source: 'lesson', isCorrect: false }).trigger, true);
  assert.equal(formatEvent({ ...base, source: 'lesson', isCorrect: true }).trigger, false);
  assert.equal(formatEvent({ ...base, source: 'chat', isCorrect: true }).trigger, true);
  assert.equal(formatEvent({ ...base, source: 'lesson', isCorrect: false }, { autoReact: false }).trigger, false);
  assert.match(formatEvent({ ...base, source: 'lesson', isCorrect: false }).text, /chose "B"; correct answer "D" → WRONG/);
  assert.equal(formatEvent({ widget: 'section', id: 's', source: 'lesson' }).trigger, false);
  assert.equal(formatEvent({ widget: 'challenge', id: 'c', submission: 'x', source: 'lesson' }).trigger, true);
});

test('childEnv strips API keys so the subscription login is used', () => {
  process.env.ANTHROPIC_API_KEY = 'sk-test';
  process.env.ANTHROPIC_AUTH_TOKEN = 'tok';
  const env = childEnv();
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined);
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_AUTH_TOKEN;
});
