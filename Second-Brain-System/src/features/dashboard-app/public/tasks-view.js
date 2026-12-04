/* ============================================================================
 * الملف: src/features/dashboard-app/public/tasks-view.js
 * Hint بالعربي: قسم «✅ المهام» (4.4.0، docs/12 القسم 3.4)، للقائد وحده، مبني بقواعد docs/18:
 *   - إضافة سريعة (العنوان والموعد) ونموذج كامل (الأولوية والأهمية، والبدء والاستحقاق، والتكرار، وتنتظر شخصاً،
 *     والمشروع، والهدف).
 *   - تبويبات: 📋 القائمة (المتأخرة، واليوم، وهذا الأسبوع، وتنتظر، ولاحقاً، وبلا موعد)، و🎯 الأهداف (السنوي والشهري
 *     بنسبة التقدّم)، و🏆 الإنجازات.
 *   كل نص عبر textContent (من el() في app.js)، ولا كود مضمّن. يُنشأ من app.js:
 *   window.SBTasksView.create(root, { el, api, button, toast, busy, formatDate, panelTabs, showPanelTab, onState }).
 * ============================================================================ */
'use strict';

(function () {
  const WEEKDAYS = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

  function create(root, h) {
    const el = h.el;
    const st = { data: null, project: '', editing: null, editingGoal: null };

    // ===================== أدوات =====================
    function selectOf(options, value) {
      const s = el('select');
      options.forEach((o) => s.appendChild(el('option', { text: o.label, attrs: { value: o.value } })));
      s.value = value === undefined || value === null ? '' : String(value);
      return s;
    }
    function input(type, value, attrs) {
      const i = el('input', { attrs: Object.assign({ type: type }, attrs || {}) });
      if (type === 'checkbox') i.checked = Boolean(value);
      else i.value = value === undefined || value === null ? '' : String(value);
      return i;
    }
    function labeled(text, field, cls) {
      return el('label', { className: cls || '', children: [el('span', { text: text }), field] });
    }
    function dayAr(day) {
      if (!day) return '';
      const d = new Date(day + 'T00:00:00');
      return d.toLocaleDateString('ar', { weekday: 'short', day: 'numeric', month: 'short' });
    }
    function projectOptions(withAll) {
      const list = (st.data ? st.data.projects : []).map((p) => ({ value: p.id, label: p.name }));
      return [{ value: '', label: withAll ? 'كل المشاريع' : '— بلا مشروع —' }].concat(list);
    }
    function goalOptions() {
      const list = (st.data ? st.data.goals : []).filter((g) => g.status === 'active').map((g) => ({ value: g.id, label: (g.level === 'year' ? '🎯 ' : '↳ ') + g.title + ' (' + g.period + ')' }));
      return [{ value: '', label: '— بلا هدف —' }].concat(list);
    }

    // ===================== الهيكل =====================
    const summary = el('p', { className: 'muted' });
    const projectFilter = selectOf([{ value: '', label: 'كل المشاريع' }]);
    projectFilter.addEventListener('change', () => {
      st.project = projectFilter.value;
      load();
    });
    const quickTitle = input('text', '', { maxlength: '300', placeholder: '➕ مهمة جديدة… (Enter للإضافة)' });
    const quickDue = input('date', '');
    const quick = el('form', { className: 'tasks-quick', children: [labeled('', quickTitle, 'grow'), labeled('', quickDue), el('button', { className: 'btn btn-primary', text: 'إضافة', attrs: { type: 'submit' } })] });
    quick.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!quickTitle.value.trim()) return;
      h.busy(quick.querySelector('button'), async () => {
        const r = await h.api('/api/tasks/save', { title: quickTitle.value, due: quickDue.value || null, projectId: st.project || null });
        h.toast(r.messageAr, 'ok');
        quickTitle.value = '';
        quickDue.value = '';
        await load();
      });
    });
    const formCard = el('div', { className: 'card tasks-form', attrs: { hidden: 'hidden' } });
    const listPane = el('div', { className: 'tasks-groups' });
    const goalsPane = el('div', { className: 'stack' });
    const achievementsPane = el('div', { className: 'stack' });
    const moreBtn = h.button('📝 مهمة بتفاصيل كاملة', 'btn-ghost btn-sm', () => openForm(null));

    root.replaceChildren(
      el('div', { className: 'row', children: [summary, labeled('المشروع ', projectFilter, 'small')] }),
      el('div', { className: 'card', children: [quick, el('div', { className: 'card-actions', children: [moreBtn] })] }),
      formCard,
      ...h.panelTabs('tasks', [
        { id: 'list', label: '📋 القائمة', children: [listPane] },
        { id: 'goals', label: '🎯 الأهداف', children: [goalsPane] },
        { id: 'done', label: '🏆 الإنجازات', children: [achievementsPane] },
      ])
    );

    // ===================== نموذج المهمة الكامل =====================
    function openForm(task) {
      st.editing = task;
      const t = task || {};
      const rec = t.recurrence || null;
      const title = input('text', t.title, { maxlength: '300', required: 'required' });
      const notes = el('textarea', { attrs: { rows: '3', maxlength: '5000' } });
      notes.value = t.notes || '';
      const priority = selectOf([{ value: 'high', label: '🔺 عالية' }, { value: 'normal', label: 'عادية' }, { value: 'low', label: 'منخفضة' }], t.priority || 'normal');
      const important = input('checkbox', t.important);
      const start = input('date', t.start);
      const due = input('date', t.due);
      const recKind = selectOf([{ value: '', label: 'لا تتكرر' }, { value: 'daily', label: 'يومياً' }, { value: 'weekly', label: 'أسبوعياً' }, { value: 'monthly', label: 'شهرياً' }, { value: 'weekdays', label: 'أيام محددة من الأسبوع' }], rec ? rec.kind : '');
      const every = input('number', rec ? rec.every : 1, { min: '1', max: '365' });
      const dayBoxes = WEEKDAYS.map((name, i) => {
        const c = input('checkbox', rec && rec.days && rec.days.indexOf(i) >= 0);
        c.value = String(i);
        return el('label', { className: 'chip', children: [c, el('span', { text: ' ' + name })] });
      });
      const daysRow = el('div', { className: 'chips', children: dayBoxes });
      const everyRow = labeled('كل (عدد)', every);
      const syncRec = () => {
        everyRow.hidden = !recKind.value || recKind.value === 'weekdays';
        daysRow.hidden = recKind.value !== 'weekdays';
      };
      recKind.addEventListener('change', syncRec);
      syncRec();
      const waitingFor = input('text', t.waitingFor, { maxlength: '120', placeholder: 'اسم الشخص (اختياري)' });
      const project = selectOf(projectOptions(false), t.projectId || st.project || '');
      const goal = selectOf(goalOptions(), t.goalId || '');
      const save = el('button', { className: 'btn btn-primary', text: task ? '💾 حفظ' : '➕ إضافة', attrs: { type: 'submit' } });
      const form = el('form', {
        className: 'form-grid',
        children: [
          labeled('العنوان', title, 'span-2'),
          labeled('ملاحظات', notes, 'span-2'),
          labeled('الأولوية', priority),
          el('label', { className: 'check', children: [important, el('span', { text: ' ⭐ مهمة (أهمية عالية)' })] }),
          labeled('البدء (اختياري)', start),
          labeled('الاستحقاق', due),
          labeled('التكرار', recKind),
          everyRow,
          el('div', { className: 'span-2', children: [daysRow] }),
          labeled('⏳ تنتظر', waitingFor),
          labeled('المشروع', project),
          labeled('🎯 الهدف', goal, 'span-2'),
          el('div', { className: 'span-2 form-actions', children: [save, h.button('إلغاء', 'btn-ghost', () => closeForm())] }),
        ],
      });
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        let recurrence = null;
        if (recKind.value === 'weekdays') recurrence = { kind: 'weekdays', every: 1, days: dayBoxes.map((l) => l.querySelector('input')).filter((c) => c.checked).map((c) => Number(c.value)) };
        else if (recKind.value) recurrence = { kind: recKind.value, every: Number(every.value) || 1 };
        h.busy(save, async () => {
          const r = await h.api('/api/tasks/save', {
            id: task ? task.id : undefined,
            title: title.value,
            notes: notes.value,
            priority: priority.value,
            important: important.checked,
            start: start.value || null,
            due: due.value || null,
            recurrence: recurrence,
            waitingFor: waitingFor.value,
            projectId: project.value || null,
            goalId: goal.value || null,
          });
          h.toast(r.messageAr, 'ok');
          closeForm();
          await load();
        });
      });
      formCard.replaceChildren(el('h2', { text: task ? '✏️ تعديل المهمة' : '📝 مهمة جديدة' }), form);
      formCard.hidden = false;
      formCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
      title.focus();
    }
    function closeForm() {
      st.editing = null;
      formCard.hidden = true;
      formCard.replaceChildren();
    }

    // ===================== القائمة =====================
    function taskRow(t) {
      const done = t.status === 'done';
      const check = h.button(done ? '↩️' : '✅', 'btn-ghost btn-sm task-check', (e) =>
        h.busy(e.currentTarget, async () => {
          const r = await h.api(done ? '/api/tasks/reopen' : '/api/tasks/complete', { id: t.id });
          h.toast(r.messageAr, 'ok');
          await load();
        })
      );
      check.title = done ? 'إعادة فتح' : 'أنجزت';
      const meta = [];
      if (t.important) meta.push(el('span', { className: 'badge warn', text: '⭐ مهمة' }));
      if (t.priority === 'high') meta.push(el('span', { className: 'badge danger', text: '🔺 عالية' }));
      if (t.priority === 'low') meta.push(el('span', { className: 'badge', text: 'منخفضة' }));
      if (t.due) meta.push(el('span', { className: 'badge' + (t.group === 'overdue' ? ' danger' : ''), text: '📅 ' + dayAr(t.due) }));
      if (t.start && t.group === 'later') meta.push(el('span', { className: 'badge', text: '▶️ يبدأ ' + dayAr(t.start) }));
      if (t.recurrenceAr) meta.push(el('span', { className: 'badge', text: t.recurrenceAr + (t.doneCount ? ' · ' + t.doneCount + '×' : '') }));
      if (t.waitingFor) meta.push(el('span', { className: 'badge warn', text: '⏳ ينتظر: ' + t.waitingFor }));
      if (t.status === 'doing') meta.push(el('span', { className: 'badge ok', text: '🔧 قيد العمل' }));
      if (t.projectName) meta.push(el('span', { className: 'badge', text: '📁 ' + t.projectName }));
      if (t.goalTitle) meta.push(el('span', { className: 'badge', text: '🎯 ' + t.goalTitle }));
      const statusSel = done
        ? null
        : selectOf([{ value: 'todo', label: 'للتنفيذ' }, { value: 'doing', label: 'قيد العمل' }, { value: 'waiting', label: 'بانتظار' }], t.status);
      if (statusSel) {
        statusSel.className = 'task-status';
        statusSel.addEventListener('change', () =>
          h.busy(statusSel, async () => {
            await h.api('/api/tasks/status', { id: t.id, status: statusSel.value });
            await load();
          })
        );
      }
      return el('div', {
        className: 'list-item task-row' + (done ? ' is-done' : ''),
        children: [
          check,
          el('div', {
            className: 'task-main',
            children: [el('strong', { className: 'task-title', text: t.title }), t.notes ? el('p', { className: 'small muted pre-wrap', text: t.notes.slice(0, 300) }) : null, meta.length ? el('div', { className: 'task-meta', children: meta }) : null],
          }),
          el('div', {
            className: 'task-actions',
            children: [
              statusSel,
              done ? null : h.button('✏️', 'btn-ghost btn-sm', () => openForm(t), { title: 'تعديل' }),
              h.button('🗑️', 'btn-ghost btn-sm', (e) => {
                if (!window.confirm('حذف «' + t.title + '»؟ إنجازاتها السابقة تبقى في السجل.')) return;
                h.busy(e.currentTarget, async () => {
                  const r = await h.api('/api/tasks/delete', { id: t.id });
                  h.toast(r.messageAr, 'ok');
                  await load();
                });
              }, { title: 'حذف' }),
            ],
          }),
        ],
      });
    }

    function renderList() {
      const groups = st.data.groups.filter((g) => g.tasks.length);
      const parts = groups.map((g) =>
        el('section', {
          className: 'tasks-group tasks-group-' + g.id,
          children: [el('h3', { text: g.labelAr + ' (' + g.tasks.length + ')' }), el('div', { className: 'list compact', children: g.tasks.map(taskRow) })],
        })
      );
      if (!parts.length) parts.push(el('div', { className: 'empty-state', text: '✨ لا مهام مفتوحة. أضف مهمة من الأعلى.' }));
      if (st.data.doneRecently.length) {
        parts.push(el('details', { className: 'tasks-group', children: [el('summary', { text: '✔️ المنجزة مؤخراً (' + st.data.doneRecently.length + ')' }), el('div', { className: 'list compact', children: st.data.doneRecently.map(taskRow) })] }));
      }
      listPane.replaceChildren(...parts);
    }

    // ===================== الأهداف =====================
    function progressBar(p) {
      const bar = el('div', { className: 'progress', attrs: { role: 'progressbar', 'aria-valuenow': String(p), 'aria-valuemin': '0', 'aria-valuemax': '100' } });
      const fill = el('span');
      fill.style.width = p + '%';
      bar.appendChild(fill);
      return el('div', { className: 'progress-row', children: [bar, el('span', { className: 'small', text: p + '%' })] });
    }

    function goalForm(goal) {
      st.editingGoal = goal;
      const g = goal || {};
      const now = new Date();
      const title = input('text', g.title, { maxlength: '300', required: 'required' });
      const level = selectOf([{ value: 'year', label: 'سنوي' }, { value: 'month', label: 'شهري' }], g.level || 'year');
      const year = input('number', g.level === 'year' ? g.period : now.getFullYear(), { min: '2000', max: '2100' });
      const month = input('month', g.level === 'month' ? g.period : now.toISOString().slice(0, 7));
      const parents = (st.data.goals || []).filter((x) => x.level === 'year' && x.status === 'active').map((x) => ({ value: x.id, label: x.title + ' (' + x.period + ')' }));
      const parent = selectOf([{ value: '', label: '— بلا هدف سنوي —' }].concat(parents), g.parentId || '');
      const project = selectOf(projectOptions(false), g.projectId || '');
      const yearRow = labeled('السنة', year);
      const monthRow = labeled('الشهر', month);
      const parentRow = labeled('تحت الهدف السنوي', parent);
      const sync = () => {
        yearRow.hidden = level.value !== 'year';
        monthRow.hidden = parentRow.hidden = level.value !== 'month';
      };
      level.addEventListener('change', sync);
      sync();
      const save = el('button', { className: 'btn btn-primary btn-sm', text: goal ? '💾 حفظ الهدف' : '🎯 إضافة الهدف', attrs: { type: 'submit' } });
      const form = el('form', { className: 'form-grid', children: [labeled('الهدف', title, 'span-2'), labeled('المستوى', level), yearRow, monthRow, parentRow, labeled('المشروع', project), el('div', { className: 'span-2 form-actions', children: [save, goal ? h.button('إلغاء', 'btn-ghost btn-sm', () => (st.editingGoal = null, renderGoals())) : null] })] });
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        h.busy(save, async () => {
          const r = await h.api('/api/goals/save', {
            id: goal ? goal.id : undefined,
            title: title.value,
            level: level.value,
            period: level.value === 'year' ? String(year.value) : month.value,
            parentId: level.value === 'month' ? parent.value || null : null,
            projectId: project.value || null,
          });
          h.toast(r.messageAr, 'ok');
          st.editingGoal = null;
          await load();
        });
      });
      return el('details', { className: 'card', attrs: goal ? { open: 'open' } : {}, children: [el('summary', { text: goal ? '✏️ تعديل الهدف' : '➕ هدف جديد' }), form] });
    }

    function goalCard(g, children) {
      const actions = [
        h.button('✏️', 'btn-ghost btn-sm', () => ((st.editingGoal = g), renderGoals()), { title: 'تعديل' }),
        g.status === 'active'
          ? h.button('✅ تحقّق', 'btn-ghost btn-sm', (e) => h.busy(e.currentTarget, async () => (await h.api('/api/goals/save', { id: g.id, status: 'done' }), await load())))
          : h.button('↩️ إعادة', 'btn-ghost btn-sm', (e) => h.busy(e.currentTarget, async () => (await h.api('/api/goals/save', { id: g.id, status: 'active' }), await load()))),
        h.button('🗑️', 'btn-ghost btn-sm', (e) => {
          if (!window.confirm('حذف الهدف «' + g.title + '»؟ مهامه وأهدافه الفرعية تبقى بلا هدف.')) return;
          h.busy(e.currentTarget, async () => (h.toast((await h.api('/api/goals/delete', { id: g.id })).messageAr, 'ok'), await load()));
        }, { title: 'حذف' }),
      ];
      return el('div', {
        className: 'list-item goal-item' + (g.status !== 'active' ? ' is-done' : ''),
        children: [
          el('div', { className: 'row', children: [el('strong', { text: (g.level === 'year' ? '🎯 ' : '↳ ') + g.title }), el('span', { className: 'small muted', text: g.period + (g.projectName ? ' · 📁 ' + g.projectName : '') + (g.status === 'done' ? ' · ✅ تحقّق' : g.status === 'dropped' ? ' · ⏸️ متوقف' : '') })] }),
          progressBar(g.progress),
          el('p', { className: 'small muted', text: g.taskCount ? g.openTasks + ' مفتوحة من ' + g.taskCount + (g.recurringDone ? ' · 🔁 أُنجزت المتكررة ' + g.recurringDone + ' مرة' : '') : 'لا مهام مرتبطة بعد.' }),
          el('div', { className: 'card-actions', children: actions }),
          children && children.length ? el('div', { className: 'goal-children', children: children }) : null,
        ],
      });
    }

    function renderGoals() {
      const goals = st.data.goals;
      const years = goals.filter((g) => g.level === 'year');
      const months = goals.filter((g) => g.level === 'month');
      const tree = years.map((y) => goalCard(y, months.filter((m) => m.parentId === y.id).map((m) => goalCard(m))));
      const orphans = months.filter((m) => !m.parentId || !years.some((y) => y.id === m.parentId)).map((m) => goalCard(m));
      goalsPane.replaceChildren(
        goalForm(st.editingGoal),
        ...(tree.length || orphans.length ? tree.concat(orphans) : [el('div', { className: 'empty-state', text: '🎯 لا أهداف بعد. أضف هدفاً سنوياً ثم أهدافه الشهرية، واربط بها المهام.' })])
      );
    }

    // ===================== الإنجازات =====================
    async function renderAchievements() {
      let r;
      try {
        r = await h.api('/api/tasks/achievements');
      } catch (e) {
        return;
      }
      if (!r.items.length) {
        achievementsPane.replaceChildren(el('div', { className: 'empty-state', text: '🏆 لا إنجازات بعد. كل مهمة تنجزها تُسجَّل هنا بتاريخها.' }));
        return;
      }
      const groups = [];
      let cur = null;
      r.items.forEach((it) => {
        const month = it.completedAt.slice(0, 7);
        if (!cur || cur.month !== month) groups.push((cur = { month: month, items: [] }));
        cur.items.push(it);
      });
      achievementsPane.replaceChildren(
        el('p', { className: 'muted', text: r.summaryAr }),
        ...groups.map((g) =>
          el('section', {
            className: 'timeline-month',
            children: [
              el('h3', { text: new Date(g.month + '-01T00:00:00').toLocaleDateString('ar', { year: 'numeric', month: 'long' }) + ' (' + g.items.length + ')' }),
              el('ul', {
                className: 'plain-list',
                children: g.items.map((it) =>
                  el('li', {
                    children: [
                      el('span', { text: '🏆 ' + it.title }),
                      el('span', { className: 'muted small', text: ' — ' + h.formatDate(it.completedAt) + (it.recurring ? ' · 🔁' : '') + (it.projectName ? ' · 📁 ' + it.projectName : '') + (it.goalTitle ? ' · 🎯 ' + it.goalTitle : '') }),
                    ],
                  })
                ),
              }),
            ],
          })
        )
      );
    }

    // ===================== التحميل =====================
    async function load() {
      st.data = await h.api('/api/tasks/state' + (st.project ? '?project=' + encodeURIComponent(st.project) : ''));
      summary.textContent = st.data.summaryAr + (st.data.unreadable ? ' ⚠️ ' + st.data.unreadable + ' سجل لا يُقرأ.' : '');
      const keep = projectFilter.value;
      projectFilter.replaceChildren(...projectOptions(true).map((o) => el('option', { text: o.label, attrs: { value: o.value } })));
      projectFilter.value = keep;
      renderList();
      renderGoals();
      renderAchievements();
      if (h.onState) h.onState(st.data);
      return st.data;
    }

    function clear() {
      st.data = null;
      closeForm();
      [listPane, goalsPane, achievementsPane].forEach((n) => n.replaceChildren());
      summary.textContent = '';
    }

    return { load: load, clear: clear };
  }

  window.SBTasksView = { create: create };
})();
