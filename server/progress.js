// Progress store + SM-2-style spaced repetition, persisted to .tutor/progress.json.
const DAY = 24 * 60 * 60 * 1000;
const QUALITY = { correct: 5, partial: 3, wrong: 1 };
const MAX_EVIDENCE = 50;

export class Progress {
  constructor(store) {
    this.store = store;
  }

  load() {
    const p = this.store.readJSON('progress.json', { version: 1, objectives: {} });
    p.objectives ||= {};
    return p;
  }

  save(p) {
    this.store.writeJSON('progress.json', p);
  }

  #objective(p, id, lessonId) {
    const key = String(id).trim();
    if (!key) throw new Error('objective id is required');
    const o = (p.objectives[key] ||= { mastery: 0, evidence: [], srs: null });
    if (lessonId && !o.lesson) o.lesson = lessonId;
    return o;
  }

  recordEvidence({ objective, result, note = '', lessonId }) {
    if (!(result in QUALITY)) throw new Error('result must be correct | partial | wrong');
    const p = this.load();
    const o = this.#objective(p, objective, lessonId);
    o.evidence.push({ ts: new Date().toISOString(), result, note: String(note).slice(0, 500) });
    if (o.evidence.length > MAX_EVIDENCE) o.evidence.splice(0, o.evidence.length - MAX_EVIDENCE);
    o.srs = sm2(o.srs, QUALITY[result]);
    this.save(p);
    return { objective, mastery: o.mastery, nextReview: o.srs.due };
  }

  setMastery({ objective, level, lessonId }) {
    const lv = Math.max(0, Math.min(3, Math.round(Number(level))));
    const p = this.load();
    const o = this.#objective(p, objective, lessonId);
    o.mastery = lv;
    o.masteryUpdatedAt = new Date().toISOString();
    this.save(p);
    return { objective, mastery: lv };
  }

  scheduleReview({ objective, dueInDays, lessonId }) {
    const days = Math.max(0, Number(dueInDays) || 0);
    const p = this.load();
    const o = this.#objective(p, objective, lessonId);
    o.srs = { ...(o.srs || { reps: 0, ease: 2.5 }), interval: days, due: new Date(Date.now() + days * DAY).toISOString() };
    this.save(p);
    return { objective, due: o.srs.due };
  }

  // Compact view used by get_progress, the dashboard and the context preamble.
  summary(lessons = []) {
    const p = this.load();
    const now = Date.now();
    const titles = {};
    for (const l of lessons) for (const ob of l.objectives || []) titles[ob.id] = { text: ob.text, lesson: l.id };

    const objectives = [];
    const ids = new Set([...Object.keys(titles), ...Object.keys(p.objectives)]);
    for (const id of ids) {
      const o = p.objectives[id] || { mastery: 0, evidence: [], srs: null };
      const last = o.evidence.at(-1);
      objectives.push({
        id,
        text: titles[id]?.text || '',
        lesson: titles[id]?.lesson || o.lesson || null,
        mastery: o.mastery || 0,
        attempts: o.evidence.length,
        last: last ? { result: last.result, ts: last.ts, note: last.note } : null,
        due: o.srs?.due || null,
        isDue: !!(o.srs?.due && Date.parse(o.srs.due) <= now),
      });
    }

    const mistakes = [];
    for (const [id, o] of Object.entries(p.objectives)) {
      for (const e of o.evidence) if (e.result !== 'correct') mistakes.push({ objective: id, ...e });
    }
    mistakes.sort((a, b) => b.ts.localeCompare(a.ts));

    return {
      objectives,
      dueForReview: objectives.filter((o) => o.isDue).map((o) => o.id),
      recentMistakes: mistakes.slice(0, 8),
    };
  }
}

export function sm2(prev, q) {
  let { reps = 0, interval = 0, ease = 2.5 } = prev || {};
  if (q < 3) {
    reps = 0;
    interval = 1;
  } else {
    reps += 1;
    interval = reps === 1 ? 1 : reps === 2 ? 6 : Math.round(Math.max(1, interval) * ease);
  }
  ease = Math.max(1.3, ease + 0.1 - (5 - q) * (0.08 + (5 - q) * 0.02));
  return { reps, interval, ease: Math.round(ease * 100) / 100, due: new Date(Date.now() + interval * DAY).toISOString() };
}
