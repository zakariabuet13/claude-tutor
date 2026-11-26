// Turns widget/lesson interaction events into compact context lines for the agent,
// and decides whether an event should start an agent turn now or wait for the next message.
const q = (s, n = 160) => JSON.stringify(String(s ?? '').replace(/\s+/g, ' ').slice(0, n));

export function formatEvent(ev, { autoReact = true, lessonFirst = false } = {}) {
  const where = ev.source === 'chat' ? 'chat widget' : `lesson ${ev.lessonId || ''}`.trim();
  const tag = `${q(ev.id || '?', 60)}${ev.objective ? ` [objective ${ev.objective}]` : ''} (${where})`;
  // Widgets the agent itself put into the chat are always answered: the agent is waiting.
  const fromChat = ev.source === 'chat';
  let text;
  let trigger = false;

  switch (ev.widget || ev.kind) {
    case 'quiz':
      text = `[event] quiz ${tag}: question ${q(ev.question)}; chose ${q(ev.chosenText)}; correct answer ${q(ev.correctText)} → ${ev.isCorrect ? 'CORRECT' : 'WRONG'}`;
      trigger = fromChat || !ev.isCorrect;
      break;
    case 'order':
      text = `[event] order ${tag}: submitted ${q((ev.submitted || []).join(' → '), 400)}; ${ev.correctCount}/${ev.total} in the right place → ${ev.isCorrect ? 'CORRECT' : 'WRONG'}`;
      trigger = fromChat || !ev.isCorrect;
      break;
    case 'fill':
      if (ev.free) {
        text = `[event] free-text answer ${tag}: prompt ${q(ev.prompt)}; learner wrote ${q(ev.answer, 1500)}. Grade it.`;
        trigger = true;
      } else {
        const parts = (ev.answers || []).map((a, i) => `${q(a, 60)}${ev.results?.[i] ? ' ✓' : ` ✗ (expected ${q(ev.expected?.[i], 60)})`}`);
        text = `[event] fill-in-the-blank ${tag}: ${parts.join(', ')} → ${ev.isCorrect ? 'CORRECT' : 'SOME WRONG'}`;
        trigger = fromChat || !ev.isCorrect;
      }
      break;
    case 'challenge':
      text = `[event] challenge submitted ${tag}: task ${q(ev.task, 300)}; submission ${q(ev.submission, 3000)}${ev.hintsUsed ? `; used ${ev.hintsUsed} hint(s)` : ''}. Grade it against the rubric.`;
      trigger = true;
      break;
    case 'reveal':
      text = `[event] flashcard ${tag}: ${q(ev.front)} self-rated ${q(ev.rating)}`;
      trigger = fromChat;
      break;
    case 'terminal':
      text = `[event] terminal simulation ${tag}: ${ev.completed ? 'completed' : `step ${ev.step}`}${ev.typed ? `; learner typed ${q(ev.typed)}` : ''}`;
      trigger = fromChat && ev.completed;
      break;
    case 'flow':
      text = `[event] flowchart ${tag}: stepped through ${ev.step}/${ev.total}${ev.completed ? ' (finished)' : ''}`;
      trigger = false;
      break;
    case 'diagram':
      text = `[event] diagram ${tag}: opened hotspot ${q(ev.hotspot)}`;
      trigger = false;
      break;
    case 'section':
      text = `[event] learner reached section #${ev.id} of lesson ${ev.lessonId}`;
      trigger = false;
      break;
    default:
      text = `[event] ${tag}: ${q(JSON.stringify(ev), 400)}`;
      trigger = false;
  }
  trigger = trigger && (autoReact || fromChat);
  // Lesson chats: the lesson pane leads. Remind the tutor on every turn it is pulled into
  // (this also reaches resumed sessions whose system prompt predates the rule).
  if (trigger && lessonFirst) text += fromChat ? LESSON_FIRST_CHAT : LESSON_FIRST_LESSON;
  return { text, trigger };
}

const LESSON_FIRST_LESSON = '\n(Lesson-first: address only this concept. Re-explain it differently, then verify with a fresh question on the same concept. Do not move on to later sections or new concepts.)';
const LESSON_FIRST_CHAT = '\n(Lesson-first: if this confirms the concept, say what they got right, record evidence and hand back to the lesson in one line, then stop. If not, re-explain and verify again. Do not move on to later sections or new concepts.)';
