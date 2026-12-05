/* ============================================================================
 * الملف: src/features/dashboard-app/public/tasks-view.js
 * Hint بالعربي: قسم «✅ المهام» (4.4.0، docs/12 القسم 3.4)، للقائد وحده، مبني بقواعد docs/18:
 *   - إضافة سريعة (العنوان والموعد) ونموذج كامل (الأولوية والأهمية، والبدء والاستحقاق، والتكرار، وتنتظر شخصاً،
 *     والمشروع، والهدف).
 *   - تبويبات: 📋 القائمة (المتأخرة، واليوم، وهذا الأسبوع، وتنتظر، ولاحقاً، وبلا موعد)، و🗂️ اللوحة (Kanban بأعمدة
 *     الحالة، بالسحب أو بقائمة «نقل إلى»، لمشروع أو للكل، 4.4.1)، و🎯 الأهداف (السنوي والشهري بنسبة التقدّم)،
 *     و🌱 التطور (مجالات التعلّم ومهاراتها بمستواها وتمرّنها، 4.4.1)، و🏆 الإنجازات.
 *   - 4.4.2: بطاقة «📝 أضيفها كمهمة؟» تحت رد المساعد (suggestionCard): لكل اقتراح عنوان وموعد ومشروع
 *     قابلة للتعديل، و«➕ أضف» و«✕». لا يُنشأ شيء إلا بضغطة القائد.
 *   كل نص عبر textContent (من el() في app.js)، ولا كود مضمّن. يُنشأ من app.js:
 *   window.SBTasksView.create(root, { el, api, button, toast, busy, formatDate, panelTabs, showPanelTab, onState }).
 * ============================================================================ */
'use strict';

(function () {
  const WEEKDAYS = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

  function create(root, h) {
    const el = h.el;
    const st = { data: null, board: null, growth: null, project: '', editing: null, editingGoal: null, editingGrowth: null };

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
    function skillOptions() {
      const list = (st.data && st.data.skills ? st.data.skills : []).map((x) => ({ value: x.id, label: '🌱 ' + x.title + (x.areaTitle ? ' (' + x.areaTitle + ')' : '') }));
      return [{ value: '', label: '— بلا مهارة —' }].concat(list);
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
    const boardPane = el('div', { className: 'stack' });
    const growthPane = el('div', { className: 'stack' });
    const achievementsPane = el('div', { className: 'stack' });
    const moreBtn = h.button('📝 مهمة بتفاصيل كاملة', 'btn-ghost btn-sm', () => openForm(null));

    root.replaceChildren(
      el('div', { className: 'row', children: [summary, labeled('المشروع ', projectFilter, 'small')] }),
      el('div', { className: 'card', children: [quick, el('div', { className: 'card-actions', children: [moreBtn] })] }),
      formCard,
      ...h.panelTabs('tasks', [
        { id: 'list', label: '📋 القائمة', children: [listPane] },
        { id: 'board', label: '🗂️ اللوحة', children: [boardPane] },
        { id: 'goals', label: '🎯 الأهداف', children: [goalsPane] },
        { id: 'growth', label: '🌱 التطور', children: [growthPane] },
        { id: 'done', label: '🏆 الإنجازات', children: [achievementsPane] },
      ])
    );

    // ===================== نموذج المهمة الكامل =====================
    function openForm(task, preset) {
      st.editing = task;
      const t = task || preset || {};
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
      const skill = selectOf(skillOptions(), t.skillId || '');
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
          labeled('🎯 الهدف', goal),
          labeled('🌱 المهارة', skill),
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
            skillId: skill.value || null,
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
      if (t.skillTitle) meta.push(el('span', { className: 'badge', text: '🌱 ' + t.skillTitle }));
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
      const skill = selectOf(skillOptions(), g.skillId || '');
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
      const form = el('form', { className: 'form-grid', children: [labeled('الهدف', title, 'span-2'), labeled('المستوى', level), yearRow, monthRow, parentRow, labeled('المشروع', project), labeled('🌱 المهارة', skill), el('div', { className: 'span-2 form-actions', children: [save, goal ? h.button('إلغاء', 'btn-ghost btn-sm', () => (st.editingGoal = null, renderGoals())) : null] })] });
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
            skillId: skill.value || null,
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
          el('div', { className: 'row', children: [el('strong', { text: (g.level === 'year' ? '🎯 ' : '↳ ') + g.title }), el('span', { className: 'small muted', text: g.period + (g.projectName ? ' · 📁 ' + g.projectName : '') + (g.skillTitle ? ' · 🌱 ' + g.skillTitle : '') + (g.status === 'done' ? ' · ✅ تحقّق' : g.status === 'dropped' ? ' · ⏸️ متوقف' : '') })] }),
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

    // ===================== 4.4.1: لوحة Kanban =====================
    async function moveTo(id, to, ctl) {
      const go = async () => {
        const r = await h.api('/api/tasks/move', { id: id, to: to });
        h.toast(r.messageAr, 'ok');
        await load();
      };
      if (ctl) return h.busy(ctl, go);
      try {
        await go();
      } catch (e) {
        h.toast('❌ ' + e.message, 'error');
      }
    }

    function boardCard(t, columnId) {
      const meta = [];
      if (t.important) meta.push(el('span', { className: 'badge warn', text: '⭐' }));
      if (t.priority === 'high') meta.push(el('span', { className: 'badge danger', text: '🔺' }));
      if (t.due) meta.push(el('span', { className: 'badge' + (t.group === 'overdue' ? ' danger' : ''), text: '📅 ' + dayAr(t.due) }));
      if (t.recurrenceAr) meta.push(el('span', { className: 'badge', text: '🔁' }));
      if (t.waitingFor) meta.push(el('span', { className: 'badge warn', text: '⏳ ' + t.waitingFor }));
      if (t.projectName && !st.project) meta.push(el('span', { className: 'badge', text: '📁 ' + t.projectName }));
      if (t.skillTitle) meta.push(el('span', { className: 'badge', text: '🌱 ' + t.skillTitle }));
      // 4.5.3 (ملاحظة القائد): البطاقة المنجزة نهاية الطريق: علامة ✅ وتاريخ الإنجاز، بلا «نقل إلى» ولا سحب.
      // إعادة الفتح المقصودة من «📋 القائمة ← المنجزة مؤخراً ← ↩️» وحدها، فلا تُعاد مهمة منجزة بضغطة خطأ.
      if (columnId === 'done') {
        return el('div', {
          className: 'board-card is-done is-locked',
          attrs: { draggable: 'false', 'data-task-id': t.id },
          children: [
            el('strong', { className: 'task-title', text: t.title }),
            meta.length ? el('div', { className: 'task-meta', children: meta }) : null,
            el('div', { className: 'board-card-done', children: [el('span', { className: 'badge ok', text: '✅ منجزة' }), t.completedAt ? el('span', { className: 'small muted', text: h.formatDate(t.completedAt) }) : null].filter(Boolean) }),
          ].filter(Boolean),
        });
      }
      // بديل السحب للوحة المفاتيح واللمس: «نقل إلى»
      const move = selectOf(
        [{ value: '', label: '↔️ نقل إلى…' }].concat(
          st.board.columns.filter((c) => c.id !== columnId).map((c) => ({ value: c.id, label: c.labelAr }))
        ),
        ''
      );
      move.className = 'task-status';
      move.setAttribute('aria-label', 'نقل «' + t.title + '» إلى عمود آخر');
      move.addEventListener('change', () => {
        if (move.value) moveTo(t.id, move.value, move);
      });
      const card = el('div', {
        className: 'board-card',
        attrs: { draggable: 'true', 'data-task-id': t.id },
        children: [
          el('strong', { className: 'task-title', text: t.title }),
          meta.length ? el('div', { className: 'task-meta', children: meta }) : null,
          el('div', { className: 'board-card-actions', children: [move, h.button('✏️', 'btn-ghost btn-sm', () => openForm(t), { title: 'تعديل' })] }),
        ].filter(Boolean),
      });
      card.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('text/plain', t.id);
        e.dataTransfer.effectAllowed = 'move';
        card.classList.add('is-dragging');
      });
      card.addEventListener('dragend', () => card.classList.remove('is-dragging'));
      return card;
    }

    function renderBoard() {
      if (!st.board) return;
      const cols = st.board.columns.map((c) => {
        const body = el('div', { className: 'board-col-body', children: c.tasks.length ? c.tasks.map((t) => boardCard(t, c.id)) : [el('p', { className: 'small muted', text: c.id === 'done' ? 'لا منجز في آخر ' + st.board.doneDays + ' يوماً.' : 'اسحب بطاقة إلى هنا.' })] });
        const col = el('section', { className: 'board-col board-col-' + c.id, attrs: { 'aria-label': c.labelAr }, children: [el('h3', { text: c.labelAr + ' (' + c.tasks.length + ')' }), body] });
        col.addEventListener('dragover', (e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          col.classList.add('is-over');
        });
        col.addEventListener('dragleave', (e) => {
          if (!col.contains(e.relatedTarget)) col.classList.remove('is-over');
        });
        col.addEventListener('drop', (e) => {
          e.preventDefault();
          col.classList.remove('is-over');
          const id = e.dataTransfer.getData('text/plain');
          if (!id || c.tasks.some((t) => t.id === id)) return;
          moveTo(id, c.id);
        });
        return col;
      });
      boardPane.replaceChildren(
        el('p', { className: 'small muted', text: (st.project ? '📁 لوحة مشروع واحد. ' : '🗂️ لوحة كل المشاريع. ') + 'اسحب البطاقة بين الأعمدة، أو استعمل «نقل إلى». النقل إلى «منجزة» إنجاز يُسجَّل ويُقفل البطاقة (والمتكررة تعود «للتنفيذ» بموعدها التالي). ولإعادة فتح منجزة: «📋 القائمة ← المنجزة مؤخراً ← ↩️».' }),
        el('div', { className: 'board', children: cols })
      );
    }

    // ===================== 4.4.1: التطور الشخصي =====================
    function growthForm(node) {
      const n = node || {};
      const kind = selectOf([{ value: 'skill', label: '🌱 مهارة' }, { value: 'area', label: '📚 مجال تعلّم' }], n.kind || 'skill');
      if (node) kind.disabled = true;
      const title = input('text', n.title, { maxlength: '300', required: 'required' });
      const notes = el('textarea', { attrs: { rows: '2', maxlength: '5000' } });
      notes.value = n.notes || '';
      const areas = (st.growth ? st.growth.areas : []).map((a) => ({ value: a.id, label: '📚 ' + a.title }));
      const area = selectOf([{ value: '', label: '— بلا مجال —' }].concat(areas), n.areaId || '');
      const lv = (v) => selectOf([0, 1, 2, 3, 4, 5].map((i) => ({ value: String(i), label: i + ' ' + '●'.repeat(i) + '○'.repeat(5 - i) })), String(v));
      const level = lv(n.level === undefined ? 0 : n.level);
      const target = lv(n.target === undefined ? 5 : n.target);
      const areaRow = labeled('المجال', area);
      const levelRow = labeled('المستوى الحالي', level);
      const targetRow = labeled('المستوى المستهدف', target);
      const sync = () => {
        areaRow.hidden = levelRow.hidden = targetRow.hidden = kind.value !== 'skill';
      };
      kind.addEventListener('change', sync);
      sync();
      const save = el('button', { className: 'btn btn-primary btn-sm', text: node ? '💾 حفظ' : '🌱 إضافة', attrs: { type: 'submit' } });
      const form = el('form', {
        className: 'form-grid',
        children: [
          labeled('النوع', kind),
          labeled('الاسم', title),
          areaRow,
          levelRow,
          targetRow,
          labeled('ملاحظات', notes, 'span-2'),
          el('div', { className: 'span-2 form-actions', children: [save, node ? h.button('إلغاء', 'btn-ghost btn-sm', () => ((st.editingGrowth = null), renderGrowth())) : null].filter(Boolean) }),
        ],
      });
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const isSkill = kind.value === 'skill';
        h.busy(save, async () => {
          const r = await h.api('/api/growth/save', {
            id: node ? node.id : undefined,
            kind: node ? undefined : kind.value,
            title: title.value,
            notes: notes.value,
            areaId: isSkill ? area.value || null : undefined,
            level: isSkill ? Number(level.value) : undefined,
            target: isSkill ? Number(target.value) : undefined,
          });
          h.toast(r.messageAr, 'ok');
          st.editingGrowth = null;
          await load();
        });
      });
      return el('details', { className: 'card', attrs: node ? { open: 'open' } : {}, children: [el('summary', { text: node ? '✏️ تعديل «' + node.title + '»' : '➕ مجال تعلّم أو مهارة' }), form] });
    }

    function growthActions(n) {
      const acts = [];
      if (n.kind === 'skill' && n.status === 'active') {
        const step = (d, label, title) => {
          const b = h.button(label, 'btn-ghost btn-sm', (e) => h.busy(e.currentTarget, async () => (await h.api('/api/growth/save', { id: n.id, level: n.level + d }), await load())), { title: title });
          b.disabled = n.level + d < 0 || n.level + d > 5;
          return b;
        };
        acts.push(step(1, '⬆️', 'رفع المستوى'), step(-1, '⬇️', 'خفض المستوى'));
        acts.push(h.button('➕ مهمة', 'btn-ghost btn-sm', () => openForm(null, { skillId: n.id }), { title: 'مهمة جديدة لهذه المهارة' }));
      }
      acts.push(h.button('✏️', 'btn-ghost btn-sm', () => ((st.editingGrowth = n), renderGrowth()), { title: 'تعديل' }));
      if (n.kind === 'skill') {
        acts.push(
          n.status === 'active'
            ? h.button('📦', 'btn-ghost btn-sm', (e) => h.busy(e.currentTarget, async () => (await h.api('/api/growth/save', { id: n.id, status: 'archived' }), await load())), { title: 'أرشفة' })
            : h.button('↩️', 'btn-ghost btn-sm', (e) => h.busy(e.currentTarget, async () => (await h.api('/api/growth/save', { id: n.id, status: 'active' }), await load())), { title: 'إعادة تنشيط' })
        );
      }
      acts.push(
        h.button('🗑️', 'btn-ghost btn-sm', (e) => {
          const what = n.kind === 'area' ? 'المجال «' + n.title + '»؟ مهاراته تبقى بلا مجال.' : 'المهارة «' + n.title + '»؟ مهامها وأهدافها وإنجازاتها تبقى بلا مهارة.';
          if (!window.confirm('حذف ' + what)) return;
          h.busy(e.currentTarget, async () => (h.toast((await h.api('/api/growth/delete', { id: n.id })).messageAr, 'ok'), await load()));
        }, { title: 'حذف' })
      );
      return el('div', { className: 'card-actions', children: acts });
    }

    function skillCard(s) {
      const facts = [s.practiceAr];
      if (s.lastPracticed) facts.push('آخرها ' + h.formatDate(s.lastPracticed));
      if (s.openAr) facts.push(s.openAr);
      return el('div', {
        className: 'list-item skill-item' + (s.status !== 'active' ? ' is-done' : ''),
        children: [
          el('div', { className: 'row', children: [el('strong', { text: '🌱 ' + s.title }), el('span', { className: 'skill-level', attrs: { title: 'المستوى ' + s.level + ' من 5، والمستهدف ' + s.target }, text: s.levelAr + '  ·  المستهدف ' + s.target })] }),
          progressBar(s.progress),
          el('p', { className: 'small muted', text: facts.join(' · ') + (s.status !== 'active' ? ' · 📦 مؤرشفة' : '') }),
          s.goals.length ? el('ul', { className: 'plain-list small', children: s.goals.map((g) => el('li', { text: '🎯 ' + g.title + ' — ' + g.progress + '%' })) }) : null,
          s.notes ? el('p', { className: 'small pre-wrap', text: s.notes }) : null,
          growthActions(s),
        ],
      });
    }

    function renderGrowth() {
      if (!st.growth) return;
      const g = st.growth;
      const sections = g.areas.map((a) =>
        el('section', {
          className: 'card growth-area',
          children: [
            el('div', { className: 'row', children: [el('h3', { text: '📚 ' + a.title }), growthActions(a)] }),
            a.notes ? el('p', { className: 'small muted pre-wrap', text: a.notes }) : null,
            el('div', { className: 'stack', children: g.skills.filter((s) => s.areaId === a.id).map(skillCard) }),
          ].filter(Boolean),
        })
      );
      const loose = g.skills.filter((s) => !s.areaId || !g.areas.some((a) => a.id === s.areaId));
      if (loose.length) sections.push(el('section', { className: 'card growth-area', children: [el('h3', { text: '🌱 مهارات بلا مجال' }), el('div', { className: 'stack', children: loose.map(skillCard) })] }));
      growthPane.replaceChildren(
        el('p', { className: 'muted', text: g.summaryAr }),
        growthForm(st.editingGrowth),
        ...(sections.length ? sections : [el('div', { className: 'empty-state', text: '🌱 ابدأ بمجال تعلّم (مثل «البرمجة») ثم مهاراته، واربط بها المهام والأهداف: كل مهمة تنجزها لمهارة تُحسب تمرّناً لها.' })])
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
                      el('span', { className: 'muted small', text: ' — ' + h.formatDate(it.completedAt) + (it.recurring ? ' · 🔁' : '') + (it.projectName ? ' · 📁 ' + it.projectName : '') + (it.goalTitle ? ' · 🎯 ' + it.goalTitle : '') + (it.skillTitle ? ' · 🌱 ' + it.skillTitle : '') }),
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
      const q = st.project ? '?project=' + encodeURIComponent(st.project) : '';
      const all = await Promise.all([h.api('/api/tasks/state' + q), h.api('/api/tasks/board' + q), h.api('/api/growth/state')]);
      st.data = all[0];
      st.board = all[1];
      st.growth = all[2];
      summary.textContent = st.data.summaryAr + (st.data.unreadable ? ' ⚠️ ' + st.data.unreadable + ' سجل لا يُقرأ.' : '');
      const keep = projectFilter.value;
      projectFilter.replaceChildren(...projectOptions(true).map((o) => el('option', { text: o.label, attrs: { value: o.value } })));
      projectFilter.value = keep;
      renderList();
      renderBoard();
      renderGoals();
      renderGrowth();
      renderAchievements();
      if (h.onState) h.onState(st.data);
      return st.data;
    }

    function clear() {
      st.data = st.board = st.growth = null;
      closeForm();
      [listPane, boardPane, goalsPane, growthPane, achievementsPane].forEach((n) => n.replaceChildren());
      summary.textContent = '';
    }

    /** 4.4.1: فتح القسم على مشروع (من صفحة المشروع: «🗂️ لوحة مهامه») */
    function focusProject(id) {
      st.project = id || '';
      if (!Array.from(projectFilter.options).some((o) => o.value === st.project)) projectFilter.appendChild(el('option', { text: st.project, attrs: { value: st.project } }));
      projectFilter.value = st.project;
    }

    return { load: load, clear: clear, focusProject: focusProject };
  }

  /**
   * 4.4.2: بطاقة «📝 أضيفها كمهمة؟» تحت رد المساعد.
   * h: { el, api, button, toast, busy, projects: [{id,name}], onAdded }
   */
  function suggestionCard(list, h) {
    const el = h.el;
    const rows = el('div', { className: 'suggest-rows' });
    const card = el('div', { className: 'suggest-card', children: [el('strong', { text: '📝 أضيفها ' + (list.length > 1 ? 'كمهام؟' : 'كمهمة؟') }), rows] });
    let left = list.length;
    const settle = (row, text) => {
      row.replaceChildren(el('span', { className: 'small muted', text: text }));
      left -= 1;
      if (left <= 0 && addAll) addAll.remove();
    };
    const adders = [];
    list.forEach((sg) => {
      const title = el('input', { attrs: { type: 'text', maxlength: '300', 'aria-label': 'عنوان المهمة' } });
      title.value = sg.title;
      const due = el('input', { attrs: { type: 'date', 'aria-label': 'الموعد' } });
      due.value = sg.due || '';
      const project = el('select', { attrs: { 'aria-label': 'المشروع' } });
      [{ id: '', name: '— بلا مشروع —' }].concat(h.projects || []).forEach((p) => project.appendChild(el('option', { text: p.name, attrs: { value: p.id } })));
      project.value = sg.projectId || '';
      const row = el('div', { className: 'suggest-row' });
      const add = async () => {
        if (!title.value.trim()) return;
        const r = await h.api('/api/tasks/save', { title: title.value, due: due.value || null, projectId: project.value || null, priority: sg.priority === 'high' ? 'high' : 'normal' });
        const dueAr = r.task.due ? new Date(r.task.due + 'T00:00:00').toLocaleDateString('ar', { weekday: 'long', day: 'numeric', month: 'long' }) : '';
        settle(row, '✅ أُضيفت: ' + r.task.title + (dueAr ? ' — ' + dueAr : ''));
        if (h.onAdded) h.onAdded();
      };
      const addBtn = h.button('➕ أضف', 'btn-primary btn-sm', (e) => h.busy(e.currentTarget, add));
      adders.push({ row: row, add: add });
      row.append(
        ...[
          title,
          due,
          project,
          sg.priority === 'high' ? el('span', { className: 'badge danger', text: '🔺 عاجلة' }) : null,
          addBtn,
          h.button('✕', 'btn-ghost btn-sm', () => settle(row, '— تُجوهلت.'), { title: 'تجاهل', 'aria-label': 'تجاهل الاقتراح' }),
        ].filter(Boolean)
      );
      rows.appendChild(row);
    });
    let addAll = null;
    if (list.length > 1) {
      addAll = h.button('➕ أضف الكل', 'btn-ghost btn-sm', (e) =>
        h.busy(e.currentTarget, async () => {
          for (const a of adders) if (a.row.querySelector('input')) await a.add();
        })
      );
      card.appendChild(el('div', { className: 'card-actions', children: [addAll] }));
    }
    card.appendChild(el('p', { className: 'small muted', text: 'اقتراح من سؤالك والرد. لا يُضاف شيء إلا بضغطتك، وتستطيع تعديل العنوان والموعد والمشروع أولاً.' }));
    return card;
  }

  window.SBTasksView = { create: create, suggestionCard: suggestionCard };
})();
