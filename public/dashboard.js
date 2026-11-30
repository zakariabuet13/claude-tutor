// Dashboard: lessons with mastery per objective, reviews due, next-lesson authoring.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function dots(level) {
  return `<span class="mastery" title="Mastery ${level}/3">${[1, 2, 3].map((i) => `<i class="${i <= level ? 'on' : ''}"></i>`).join('')}</span>`;
}

export function renderDashboard(root, state, actions) {
  const { lessons = [], progress = { objectives: [], dueForReview: [], recentMistakes: [] } } = state;
  const byId = new Map(progress.objectives.map((o) => [o.id, o]));
  const lessonObjIds = new Set(lessons.flatMap((l) => l.objectives.map((o) => o.id)));
  const mastered = progress.objectives.filter((o) => o.mastery >= 3).length;
  const total = progress.objectives.length;
  const due = progress.dueForReview.length;
  const next = lessons.find((l) => l.objectives.some((o) => (byId.get(o.id)?.mastery || 0) < 2)) || null;

  root.innerHTML = `
    ${state.skillFound === false ? '<div class="warn-box">The <code>/tutor</code> skill files were not found (expected <code>~/.claude/skills/tutor/TUTOR-PERSONA.md</code>). The tutor runs with a minimal fallback persona.</div>' : ''}
    <div class="dash-head">
      <h1>${esc(state.workspaceName || 'Workspace')}</h1>
      <p>${lessons.length} lesson${lessons.length === 1 ? '' : 's'} · ${mastered}/${total} objectives mastered</p>
      ${(state.roadmaps || []).map((r) => `<a class="roadmap-link" href="/ws/reference/${encodeURIComponent(r.file)}" target="_blank" rel="noopener">🗺 ${esc(r.title)} ↗</a>`).join('')}
    </div>
    <div class="dash-cards">
      <div class="dash-card">
        <h3>Reviews due</h3>
        <div class="big">${due}</div>
        <button class="primary-btn" id="startReview" type="button" ${due ? '' : 'disabled'}>${due ? 'Start review' : 'Nothing due'}</button>
      </div>
      <div class="dash-card">
        <h3>Continue</h3>
        ${next ? `<div>${esc(next.title)}</div><a class="primary-btn" style="text-align:center;text-decoration:none" href="#/lesson/${encodeURIComponent(next.id)}">Open lesson</a>` : '<div class="tw-muted">No lesson in progress.</div>'}
      </div>
      <div class="dash-card">
        <h3>Next lesson</h3>
        <div class="row"><input id="nextTopic" placeholder="Topic (optional)" aria-label="Next lesson topic"></div>
        <button class="primary-btn" id="authorNext" type="button">Create next lesson</button>
      </div>
    </div>
    <div class="section-title">Lessons</div>
    <div class="lesson-list">
      ${lessons.length ? lessons.map((l) => `
        <a class="lesson-card" href="#/lesson/${encodeURIComponent(l.id)}">
          <div class="lesson-num">${l.number ? String(l.number).padStart(4, '0') : '—'}</div>
          <div>
            <h4>${esc(l.title)} ${l.interactive ? '' : '<span class="static-tag">static</span>'}</h4>
            ${l.summary ? `<p class="sum">${esc(l.summary)}</p>` : ''}
            <ul class="objs">
              ${l.objectives.map((o) => {
                const p = byId.get(o.id) || { mastery: 0 };
                return `<li>${dots(p.mastery)}<span>${esc(o.text || o.id)}</span>${p.isDue ? '<span class="due-tag">due</span>' : ''}</li>`;
              }).join('')}
            </ul>
          </div>
          <div></div>
        </a>`).join('') : `
        <div class="empty">No lessons yet. Click <strong>Create next lesson</strong> above, or run <code>/tutor</code> in Claude Code inside this workspace. New lessons appear here automatically.</div>`}
    </div>
    ${progress.objectives.some((o) => !lessonObjIds.has(o.id)) ? `
      <div class="section-title">Other tracked objectives</div>
      <ul class="objs">
        ${progress.objectives.filter((o) => !lessonObjIds.has(o.id)).map((o) => `<li>${dots(o.mastery)}<span>${esc(o.id)}</span>${o.isDue ? '<span class="due-tag">due</span>' : ''}</li>`).join('')}
      </ul>` : ''}
    ${progress.recentMistakes.length ? `
      <div class="section-title">Recent mistakes</div>
      <ul class="objs">
        ${progress.recentMistakes.slice(0, 5).map((m) => `<li><span class="due-tag">${esc(m.result)}</span><span><strong>${esc(m.objective)}</strong>${m.note ? ' — ' + esc(m.note) : ''}</span></li>`).join('')}
      </ul>` : ''}
  `;
  root.querySelector('#startReview')?.addEventListener('click', actions.startReview);
  const topic = root.querySelector('#nextTopic');
  root.querySelector('#authorNext').addEventListener('click', () => actions.authorNext(topic.value.trim()));
  topic.addEventListener('keydown', (e) => { if (e.key === 'Enter') actions.authorNext(topic.value.trim()); });
}
