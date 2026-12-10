import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/store.js';
import { Progress, sm2 } from '../server/progress.js';
import { listRoadmaps } from '../server/lessons.js';
import { formatEvent } from '../server/events.js';
import { childEnv } from '../server/claude-session.js';
import http from 'node:http';
import { allowedHost, gate, hasKey, loadKey } from '../server/lan.js';
import { startServer } from '../server/index.js';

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

test('lesson answers: latest per widget, reveal ratings accumulate, others ignored', () => {
  const s = new Store(tmp());
  s.saveLessonAnswer('l1', { widget: 'quiz', key: 'q1', chosen: 0 });
  s.saveLessonAnswer('l1', { widget: 'quiz', key: 'q1', chosen: 2 });
  s.saveLessonAnswer('l1', { widget: 'reveal', key: 'r1', card: 1, rating: 'missed' });
  s.saveLessonAnswer('l1', { widget: 'reveal', key: 'r1', card: 2, rating: 'got it' });
  s.saveLessonAnswer('l1', { widget: 'section', key: 's1' });
  const [quiz, reveal, ...rest] = s.getLessonAnswers('l1');
  assert.equal(quiz.chosen, 2);
  assert.deepEqual(reveal.ratings, ['missed', 'got it']);
  assert.equal(rest.length, 0);
  assert.deepEqual(s.getLessonAnswers('l2'), []);
});

test('listRoadmaps: only reference/*roadmap*.html, titled', () => {
  const dir = tmp();
  assert.deepEqual(listRoadmaps(dir), []);
  fs.mkdirSync(path.join(dir, 'reference'));
  fs.writeFileSync(path.join(dir, 'reference', 'x-roadmap.html'), '<title>Plan &amp; pace</title>', 'utf8');
  fs.writeFileSync(path.join(dir, 'reference', 'glossary.html'), '<title>G</title>', 'utf8');
  assert.deepEqual(listRoadmaps(dir), [{ file: 'x-roadmap.html', title: 'Plan & pace' }]);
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

test('lan: Host allowlist', () => {
  for (const lan of [false, true]) {
    assert.ok(allowedHost('localhost:4317', lan));
    assert.ok(allowedHost('127.0.0.1:4317', lan));
    assert.equal(allowedHost('evil.example:4317', lan), false);
    assert.equal(allowedHost(undefined, lan), false);
  }
  for (const name of [os.hostname(), `${os.hostname()}.local`]) {
    assert.ok(allowedHost(`${name}:4317`, true));
    assert.equal(allowedHost(`${name}:4317`, false), false);
  }
});

test('lan: gate lets loopback in, remote only with key or cookie', () => {
  const key = 'k'.repeat(32);
  const ctx = { key, port: 4317 };
  const req = (url, { from = '192.168.1.9', cookie } = {}) => ({ url, socket: { remoteAddress: from }, headers: { cookie } });

  for (const from of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) assert.equal(gate(req('/app/', { from }), ctx).action, 'allow');
  assert.equal(gate(req('/app/'), ctx).action, 'deny');
  assert.equal(gate(req('/app/?key=nope'), ctx).action, 'deny');
  assert.equal(gate(req('/app/?key='), { key: null, port: 4317 }).action, 'deny');

  const set = gate(req(`/app/?a=1&key=${key}`), ctx);
  assert.equal(set.action, 'set-cookie');
  assert.equal(set.location, '/app/?a=1');
  assert.match(set.cookie, /^tutor_key_4317=k+; HttpOnly; SameSite=Lax; Path=\/; Max-Age=\d+$/);
  assert.equal(gate(req(`//evil.example/x?key=${key}`), ctx).location, '/evil.example/x');

  const cookie = `other=1; tutor_key_4317=${key}`;
  assert.equal(gate(req('/app/', { cookie }), ctx).action, 'allow');
  assert.equal(hasKey(req('/', { cookie }), key, 5000), false);
  assert.equal(hasKey(req('/', { cookie: 'tutor_key_4317=nope' }), key, 4317), false);
});

test('lan: key persists until its file is deleted', () => {
  const store = new Store(tmp());
  const key = loadKey(store);
  assert.equal(loadKey(store), key);
  fs.rmSync(store.file('lan-key'));
  assert.notEqual(loadKey(store), key);
});

test('server: Host check, LAN names only with --lan, bad request target survives', async () => {
  const get = (port, path, host) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path, headers: { host: `${host}:${port}` }, agent: false }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
  for (const lan of [false, true]) {
    const app = await startServer({ workspace: tmp(), lan, log: () => {} });
    try {
      assert.equal(app.server.address().address, lan ? '0.0.0.0' : '127.0.0.1');
      assert.equal(await get(app.port, '/api/health', '127.0.0.1'), 200);
      assert.equal(await get(app.port, '/api/health', 'evil.example'), 403);
      assert.equal(await get(app.port, '/api/health', os.hostname()), lan ? 200 : 403);
      assert.notEqual(await get(app.port, '//', '127.0.0.1'), 200);
      assert.equal(await get(app.port, '/api/health', '127.0.0.1'), 200);
    } finally {
      app.close();
      app.server.closeAllConnections();
    }
  }
});
