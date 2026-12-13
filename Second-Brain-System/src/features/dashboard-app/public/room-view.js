/* ============================================================================
 * الملف: src/features/dashboard-app/public/room-view.js
 * Hint بالعربي: «غرفة المشروع» (5.4.0، docs/21 القسم 4.1)، للقائد وحده، بقواعد docs/18:
 *   - renderTop: «📌 المشروع» (ملخصه، والتقنيات، والفرع، وآخر إيداع، والتغييرات غير المودَعة) و«🧭 أين وصلنا»
 *     (فارغة حتى أول مهمة: يكتبها مدير العمل في 5.5.0 – 5.7.0).
 *   - renderSide: المحادثات السابقة (مع المساعد في هذه الغرفة، ومحادثات Claude و Antigravity المسحوبة لهذا المشروع)،
 *     وسجل العمل (آخر التغييرات)، وأرشيف الجسر القديم للقراءة.
 *   كل نص عبر textContent.
 *   - 5.5.0: «🛠 المهام» على الجانب (الحالة، والفريق، والفرع، و«✖️ إلغاء»)، ونافذة «➕ مهمة جديدة» (openTaskDialog):
 *     العنوان والهدف، والفريق (فريق المشروع أو لهذه المهمة، ولكل دور محرّك)، ونمط الاعتماد، والإعادة، وجهاز التنفيذ،
 *     وإن كانت في المشروع تغييرات غير مودَعة: «💾 أودِعها أولاً» أو «📦 احفظها جانباً» أو «إلغاء» (القرار 11).
 *   h: { el, button, formatDate, openConversation(id), api, toast, onTaskChanged() }
 * ============================================================================ */
'use strict';

(function () {
  function create(topRoot, sideRoot, h) {
    const el = h.el;

    function kv(pairs) {
      return el('dl', { className: 'kv', children: pairs.filter(Boolean).flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })]) });
    }

    function renderTop(d) {
      const p = d.project;
      const lastCommit = p.lastCommitDate ? h.formatDate(p.lastCommitDate) + (p.lastCommitMessage ? ' — ' + p.lastCommitMessage : '') : '—';
      const projectCard = el('div', {
        className: 'card room-card',
        children: [
          el('h2', { text: '📌 ' + p.name }),
          p.summaryAr ? el('p', { className: 'small', text: p.summaryAr }) : null,
          kv([
            ['التقنيات', (p.stack || []).join('، ') || '—'],
            ['الفرع', p.gitBranch || '— (بلا Git)'],
            ['آخر إيداع', lastCommit],
            typeof p.uncommittedChanges === 'number' && p.uncommittedChanges > 0 ? ['تغييرات غير مودَعة', String(p.uncommittedChanges)] : null,
            p.pathExists ? null : ['⚠️ المجلد', 'غير موجود على هذا الجهاز'],
          ]),
        ],
      });
      const handoff = el('div', {
        className: 'card room-card',
        children: [
          el('h2', { text: '🧭 أين وصلنا' }),
          d.handoff
            ? el('p', { className: 'pre-wrap', text: d.handoff.summaryAr })
            : el('p', { className: 'small muted', text: 'تظهر هنا خلاصة دقيقة بعد كل خطوة عمل: ماذا رُفع، وعلى أي فرع، ومتى، وما التالي. ويكتبها «مدير العمل» حين تبدأ أول مهمة (قريباً).' }),
          d.posts.length ? el('p', { className: 'small muted', text: 'آخر نشاط في الغرفة: ' + h.formatDate(d.posts[d.posts.length - 1].createdAt) + ' · ' + d.posts[d.posts.length - 1].fromName }) : null,
        ],
      });
      topRoot.replaceChildren(projectCard, handoff);
    }

    function section(title, items, emptyText) {
      return el('details', {
        className: 'room-section',
        attrs: items.length ? { open: '' } : {},
        children: [el('summary', { text: title + ' (' + items.length + ')' }), items.length ? el('ul', { className: 'plain-list room-list', children: items }) : el('p', { className: 'small muted', text: emptyText })],
      });
    }

    function renderSide(d) {
      const mine = d.assistantConversations.map((c) => {
        const li = el('li', { children: [h.button('💬 ' + c.title, 'btn-ghost btn-sm room-link', () => h.openConversation(c.id)), el('span', { className: 'small muted', text: ' ' + h.formatDate(c.updatedAt) })] });
        return li;
      });
      const agents = d.agentConversations.map((c) => el('li', { children: [el('span', { text: '🤖 ' + c.title }), el('span', { className: 'small muted', text: ' ' + h.formatDate(c.modifiedAt) })] }));
      const work = d.worklog.map((w) => el('li', { className: 'small', text: String(w).replace(/^[-*]\s*/, '') }));
      const archive = d.archive.map((t) =>
        el('li', {
          children: [
            el('details', {
              children: [
                el('summary', { text: '🧵 ' + t.title + ' · ' + (t.status === 'closed' ? 'مغلق' : 'مفتوح') + ' · ' + t.messages.length + ' جولة' }),
                ...t.messages.map((m) => el('p', { className: 'small pre-wrap', text: m.from + ' · ' + h.formatDate(m.createdAt) + '\n' + m.body })),
              ],
            }),
          ],
        })
      );
      const tasks = (d.tasks || []).map((t) =>
        el('li', {
          children: [
            el('strong', { text: '🛠 ' + t.title }),
            el('div', { className: 'small', text: t.statusAr + (t.branch ? ' · ' + t.branch : '') + ' · ' + t.runDevice.name }),
            el('div', { className: 'small muted', text: t.rolesAr }),
            t.status === 'ready' || t.status === 'stopped' || t.status === 'waiting'
              ? h.button('✖️ إلغاء', 'btn-ghost btn-sm', async (e) => {
                  if (!window.confirm('إلغاء المهمة «' + t.title + '»؟ الفرع يبقى في المستودع كما هو.')) return;
                  e.currentTarget.disabled = true;
                  try {
                    h.toast((await h.api('/api/room/task/cancel', { id: t.id })).messageAr, 'ok');
                    h.onTaskChanged();
                  } catch (err) {
                    h.toast('❌ ' + err.message, 'error');
                  }
                })
              : null,
          ],
        })
      );
      sideRoot.replaceChildren(
        ...[
        el('h2', { text: '🗂 ما سبق في هذا المشروع' }),
        section('🛠 المهام', tasks, 'لا مهام بعد: «➕ مهمة جديدة» فوق المحادثة.'),
        section('💬 محادثاتك هنا', mine, 'لا محادثات بعد في هذه الغرفة.'),
        section('🤖 جلسات Claude و Antigravity', agents, 'لا جلسات مسحوبة لهذا المشروع بعد.'),
        section('🛠 سجل العمل', work, 'لا تغييرات مسجّلة بعد.'),
        d.archive.length ? section('📦 أرشيف الجسر القديم', archive, '') : null,
        ].filter(Boolean)
      );
    }

    // ===================== 5.5.0: «➕ مهمة جديدة» =====================
    const ENGINES = [
      ['claude', 'Claude (اشتراكك)'],
      ['antigravity', 'Antigravity (اشتراكك)'],
    ];

    function engineSelect(name, value, extra, locals) {
      const opts = extra.concat(ENGINES).concat(locals);
      const sel = el('select', { attrs: { name: name, 'aria-label': name }, children: opts.map(([v, t]) => el('option', { text: t, attrs: { value: v } })) });
      sel.value = opts.some((o) => o[0] === value) ? value : opts[0][0];
      return sel;
    }

    async function openTaskDialog(projectId, presetTitle) {
      let opts;
      let models = { sources: [] };
      try {
        opts = await h.api('/api/room/task-options?projectId=' + encodeURIComponent(projectId));
      } catch (err) {
        h.toast('❌ ' + err.message, 'error');
        return;
      }
      try {
        models = await h.api('/api/assistant/models');
      } catch (e) {
        /* بلا نماذج محلية */
      }
      const locals = [];
      (models.sources || []).forEach((s) => s.models.filter((m) => m.available).forEach((m) => locals.push(['local:' + s.id + ':' + m.name, '🦙 ' + m.name + ' · ' + s.label])));
      const roles = opts.team.roles;
      const dlg = el('dialog', { className: 'task-dialog', attrs: { 'aria-label': 'مهمة جديدة' } });
      const title = el('input', { attrs: { name: 'title', maxlength: '200', required: '', placeholder: 'مثل: حسّن صفحة الدخول' } });
      title.value = presetTitle || '';
      const goal = el('textarea', { attrs: { name: 'goal', rows: '3', maxlength: '20000', placeholder: 'ما المطلوب بالضبط؟ (اختياري)' } });
      const teamMode = el('select', { attrs: { 'aria-label': 'الفريق' }, children: [el('option', { text: opts.team.saved ? '👥 فريق المشروع' : '👥 فريق المشروع (لم يُحفظ بعد: الافتراضي)', attrs: { value: 'project' } }), el('option', { text: '✏️ فريق لهذه المهمة فقط', attrs: { value: 'task' } })] });
      const plan = engineSelect('التخطيط', roles.plan, [], []);
      const exec = engineSelect('التنفيذ', roles.execute, [], locals);
      const review = engineSelect('المراجعة', roles.review, [['none', 'بلا مراجعة']], []);
      const audit = engineSelect('التدقيق', roles.audit, [['both', 'Claude و Antigravity معاً']], []);
      const saveTeam = el('input', { attrs: { type: 'checkbox' } });
      const approval = el('select', { attrs: { 'aria-label': 'الاعتماد' }, children: [el('option', { text: '✋ بعد الخطة وفي النهاية', attrs: { value: 'plan_and_final' } }), el('option', { text: '✋ في كل خطوة (أراجع كل شيء بنفسي)', attrs: { value: 'every_step' } })] });
      const retries = el('select', { attrs: { 'aria-label': 'الإعادة' }, children: [el('option', { text: 'مرة واحدة', attrs: { value: '1' } }), el('option', { text: 'مرتان', attrs: { value: '2' } })] });
      const device = el('select', { attrs: { 'aria-label': 'جهاز التنفيذ' }, children: opts.devices.map((d) => el('option', { text: (d.here ? '📍 ' : '🖥️ ') + d.name + (d.available ? '' : ' — ' + d.noteAr), attrs: Object.assign({ value: d.id }, d.available ? {} : { disabled: '' }) })) });
      const rolesBox = el('div', { className: 'form-grid', children: [el('label', { text: '📝 التخطيط', children: [plan] }), el('label', { text: '🔧 التنفيذ', children: [exec] }), el('label', { text: '🔍 المراجعة', children: [review] }), el('label', { text: '✅ التدقيق والخلاصة', children: [audit] }), el('label', { className: 'check span-2', children: [saveTeam, document.createTextNode(' احفظه فريقاً للمشروع')] })] });
      const syncTeam = () => {
        const custom = teamMode.value === 'task';
        [plan, exec, review, audit].forEach((s) => (s.disabled = !custom));
        saveTeam.disabled = !custom;
      };
      teamMode.addEventListener('change', syncTeam);
      syncTeam();
      const git = opts.git;
      const gitLine = el('p', { className: 'small ' + (git.problemAr ? 'warn' : 'muted'), text: git.problemAr ? '⚠️ ' + git.problemAr : '🌿 الفرع الحالي: ' + git.branch + (git.dirtyCount ? ' · ⚠️ ' + git.dirtyCount + ' تغييراً غير مودَع' : ' · نظيف') + (git.hasRemote ? '' : ' · بلا مستودع بعيد') + (/^sb\//.test(git.branch) ? ' · ⚠️ أنت على فرع مهمة سابقة: المهمة الجديدة تتفرّع منه' : '') });
      const dirtyBox = el('div', { className: 'card dirty-box', attrs: { hidden: '' } });
      const submit = async (dirtyAction) => {
        const payload = {
          projectId: projectId,
          title: title.value,
          goal: goal.value,
          useProjectTeam: teamMode.value === 'project',
          saveAsProjectTeam: saveTeam.checked,
          roles: { plan: plan.value, execute: exec.value, review: review.value, audit: audit.value },
          approvalMode: approval.value,
          retries: Number(retries.value),
          runDeviceId: device.value,
          dirtyAction: dirtyAction || null,
        };
        try {
          const r = await h.api('/api/room/task/create', payload);
          h.toast(r.messageAr, 'ok', 10000);
          dlg.close();
          h.onTaskChanged();
        } catch (err) {
          if (err.data && err.data.needsDirtyChoice) {
            const d = err.data.dirty;
            dirtyBox.hidden = false;
            dirtyBox.replaceChildren(
              el('p', { text: '⚠️ ' + err.message }),
              el('ul', { className: 'plain-list small', children: d.files.map((f) => el('li', { className: 'mono', text: f })) }),
              el('div', {
                className: 'card-actions',
                children: [
                  h.button('💾 أودِعها أولاً (في «' + d.branch + '»، بلا رفع)', 'btn-primary btn-sm', () => submit('commit')),
                  h.button('📦 احفظها جانباً وابدأ', 'btn-ghost btn-sm', () => submit('stash')),
                  h.button('إلغاء', 'btn-ghost btn-sm', () => dlg.close()),
                ],
              })
            );
          } else h.toast('❌ ' + err.message, 'error');
        }
      };
      const start = h.button('▶️ أنشئ المهمة', 'btn-primary', (e) => {
        if (!title.value.trim()) {
          title.focus();
          return;
        }
        submit(null);
      });
      dlg.replaceChildren(
        el('h2', { text: '➕ مهمة جديدة' }),
        gitLine,
        el('label', { text: 'العنوان', children: [title] }),
        el('label', { text: 'الهدف', children: [goal] }),
        el('label', { text: 'الفريق', children: [teamMode] }),
        rolesBox,
        el('div', { className: 'form-grid', children: [el('label', { text: 'الاعتماد', children: [approval] }), el('label', { text: 'إن رفض المراجع يعيده إلى المنفّذ', children: [retries] }), el('label', { className: 'span-2', text: 'جهاز التنفيذ', children: [device] })] }),
        dirtyBox,
        el('p', { className: 'small muted', text: 'تُنشأ المهمة «جاهزة» في فرع خاص بها، والفرع الرئيسي لا يُمسّ. و«مدير العمل» يشغّل الفريق في الإصدار التالي.' }),
        el('div', { className: 'card-actions', children: [start, h.button('إغلاق', 'btn-ghost', () => dlg.close())] })
      );
      dlg.addEventListener('close', () => dlg.remove());
      document.body.appendChild(dlg);
      dlg.showModal();
      title.focus();
    }

    return {
      openTaskDialog: openTaskDialog,
      render: (d) => {
        renderTop(d);
        renderSide(d);
      },
      clear: () => {
        topRoot.replaceChildren();
        sideRoot.replaceChildren();
      },
    };
  }

  window.SBRoomView = { create: create };
})();
