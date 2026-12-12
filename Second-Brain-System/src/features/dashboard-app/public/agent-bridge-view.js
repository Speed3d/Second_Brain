/* ============================================================================
 * الملف: src/features/dashboard-app/public/agent-bridge-view.js
 * Hint بالعربي: لوحة «🌉 جسر الوكلاء» (4.2.0، docs/12 القسم 3.3)، للقائد وحده:
 *   - «بانتظار موافقتك»: كل جولة بنصها (قابل للتعديل)، وتوصية المشرف، وملاحظة القائد، واعتماد أو إرجاع.
 *   - الخيوط: المستويات، ومفتاح نمط الاعتماد (أ / ب)، والضوابط بإصداراتها، والتوجيه، والخط الزمني،
 *     وزر «📋 نسخ أمر الاستدعاء» لكل جولة معتمدة.
 *   - الوكلاء: السجل، وسطر إعداد MCP الجاهز، وآخر ظهور، واعتماد اسم البرنامج.
 *   كل نص عبر textContent (من el() في app.js)، ولا كود مضمّن. يُنشأ من app.js:
 *   window.SBBridgeView.create(root, { el, api, button, toast, busy, formatDate, onState }).
 * ============================================================================ */
'use strict';

(function () {
  function create(root, h) {
    const el = h.el;
    const st = { data: null, threadId: null, editingAgent: null };

    // ===================== الهيكل (يُبنى مرة) =====================
    const summary = el('p', { className: 'muted', attrs: { id: 'bridgeSummary' } });
    const modeSelect = selectOf([{ value: 'A', label: '(أ) كل شيء يمرّ عليّ' }, { value: 'B', label: '(ب) المشرف يوصي وأنا أعتمد' }]);
    modeSelect.addEventListener('change', () =>
      h.busy(modeSelect, async () => {
        await h.api('/api/bridge/default-mode', { mode: modeSelect.value });
        h.toast('✅ النمط الافتراضي للخيوط الجديدة: ' + (modeSelect.value === 'A' ? '(أ)' : '(ب)'), 'ok');
      })
    );
    const queueList = el('div', { className: 'list', attrs: { id: 'bridgeQueue' } });
    const threadsList = el('div', { className: 'list', attrs: { id: 'bridgeThreads' } });
    const threadForm = el('form', { className: 'stack bridge-form', attrs: { 'data-bridge': 'thread-form' } });
    const detail = el('div', { className: 'card', attrs: { id: 'bridgeThreadDetail', hidden: 'hidden' } });
    const agentsList = el('div', { className: 'list', attrs: { id: 'bridgeAgents' } });
    const agentForm = el('form', { className: 'stack bridge-form', attrs: { 'data-bridge': 'agent-form' } });

    // 4.3.0 (docs/18): الوكلاء والنمط الافتراضي ضبط، فمكانهما «⚙️ الإعدادات ← 🔌 الربط والوكلاء» (agentsRoot)،
    // واللوحة تحمل العمل وحده (الموافقات والخيوط) ورابطاً إليهما
    const agentsCard = [
      el('h2', { text: '🤖 وكلاء الجسر' }),
      el('p', { className: 'small muted', text: 'الوكيل برنامج يشغّل نموذجاً (Claude Code، أو Antigravity، أو ollama launch claude). لكل وكيل معرّف يُكتب في إعداد MCP لبرنامجه، فيعرف الجسر من المتكلم.' }),
      el('label', { className: 'small', children: [el('span', { text: 'النمط الافتراضي للخيوط الجديدة ' }), modeSelect] }),
      agentsList,
      el('details', { attrs: { id: 'bridgeAgentDetails' }, children: [el('summary', { text: '➕ وكيل جديد / تعديل' }), agentForm] }),
    ];
    const settingsLink = h.openSettings ? h.button('⚙️ الوكلاء والنمط الافتراضي', 'btn-ghost btn-sm', () => h.openSettings()) : null;
    // replaceChildren(null) يكتب النص «null»: يُصفّى الغائب قبله
    root.replaceChildren(...[
      el('div', { className: 'row', children: [summary, settingsLink] }),
      el('div', { className: 'card', children: [el('h2', { text: '⏳ بانتظار موافقتك' }), el('p', { className: 'small muted', text: 'لا تصل جولة إلى وكيل قبل أن تعتمدها. يمكنك تعديل النص قبل الاعتماد (يبقى الأصل ظاهراً للطرفين)، أو إرجاعها إلى مرسلها بملاحظة.' }), queueList] }),
      el('div', { className: 'card', children: [el('h2', { text: '🧵 الخيوط' }), threadsList, el('details', { children: [el('summary', { text: '➕ خيط جديد' }), threadForm] })] }),
      detail,
      h.agentsRoot ? null : el('div', { className: 'card', children: agentsCard }),
    ].filter(Boolean));
    if (h.agentsRoot) h.agentsRoot.replaceChildren(...agentsCard);
    const agentsHome = h.agentsRoot || root;

    // ===================== أدوات =====================
    function selectOf(options, value) {
      const s = el('select');
      options.forEach((o) => {
        const opt = el('option', { text: o.label, attrs: { value: o.value } });
        if (o.value === value) opt.selected = true;
        s.appendChild(opt);
      });
      if (value !== undefined) s.value = value;
      return s;
    }
    function labeled(text, field) {
      return el('label', { children: [el('span', { text: text }), field] });
    }
    function textarea(value, rows, name) {
      const t = el('textarea', { attrs: { rows: String(rows || 6), maxlength: '20000', dir: 'auto' } });
      if (name) t.name = name;
      t.value = value || '';
      return t;
    }
    function input(value, attrs) {
      const i = el('input', { attrs: Object.assign({ type: 'text' }, attrs || {}) });
      i.value = value || '';
      return i;
    }
    function agentName(id) {
      const a = (st.data && st.data.agents.find((x) => x.id === id)) || null;
      return a ? a.nameAr : id;
    }
    function agentOptions(filter, withNone) {
      const list = (st.data ? st.data.agents : []).filter(filter || (() => true)).map((a) => ({ value: a.id, label: a.nameAr + ' (' + a.id + ')' }));
      return withNone ? [{ value: '', label: '— بلا مشرف —' }].concat(list) : list;
    }
    function checks(agents, selected) {
      const box = el('div', { className: 'chips' });
      agents.forEach((a) => {
        const c = el('input', { attrs: { type: 'checkbox', value: a.id } });
        c.checked = selected.indexOf(a.id) >= 0;
        box.appendChild(el('label', { className: 'chip', children: [c, el('span', { text: ' ' + a.nameAr })] }));
      });
      return box;
    }
    function checked(box) {
      return Array.from(box.querySelectorAll('input[type=checkbox]')).filter((c) => c.checked).map((c) => c.value);
    }
    async function copyText(text) {
      try {
        await navigator.clipboard.writeText(text);
        h.toast('📋 نُسخ. الصقه في محادثة الوكيل.', 'ok');
      } catch (e) {
        window.prompt('انسخ النص:', text);
      }
    }
    function verdictClass(v) {
      return v === 'approve' ? 'badge ok' : v === 'reject' ? 'badge danger' : 'badge warn';
    }
    function refsLine(refs) {
      if (!refs) return null;
      const parts = [];
      if (refs.branch) parts.push('الفرع: ' + refs.branch);
      if (refs.commits && refs.commits.length) parts.push('الإيداعات: ' + refs.commits.map((c) => c.slice(0, 8)).join('، '));
      if (refs.files && refs.files.length) parts.push('الملفات: ' + refs.files.slice(0, 6).join('، ') + (refs.files.length > 6 ? ' …' : ''));
      return parts.length ? el('p', { className: 'small mono', attrs: { dir: 'auto' }, text: '🔗 ' + parts.join(' · ') }) : null;
    }
    function endorsementBox(m, onApply) {
      if (!m.endorsement) return null;
      const e = m.endorsement;
      return el('div', {
        className: 'bridge-endorse',
        children: [
          el('div', { children: [el('span', { className: verdictClass(e.verdict), text: 'توصية ' + e.byName + ': ' + e.verdictAr })] }),
          e.note ? el('p', { className: 'small pre-wrap', text: e.note }) : null,
          e.suggestedBody && onApply ? h.button('✍️ تطبيق نصه المقترح', 'btn-ghost btn-sm', onApply) : null,
        ],
      });
    }
    function head(m) {
      return el('div', {
        className: 'row',
        children: [
          el('div', {
            children: [
              el('span', { className: 'badge', text: m.typeAr }),
              el('span', { className: m.status === 'approved' ? 'badge ok' : m.status === 'returned' ? 'badge danger' : 'badge warn', text: ' ' + (m.autoApproved ? '⚡ وصلت مباشرة' : m.statusAr) }),
              el('strong', { text: ' #' + m.seq + ' ' + m.fromName + ' ← ' + m.toNames.join('، ') }),
            ],
          }),
          el('span', { className: 'small muted', text: (m.threadTitle ? m.threadTitle + ' · ' : '') + (m.charterVersion ? 'الضوابط v' + m.charterVersion + ' · ' : '') + h.formatDate(m.createdAt) }),
        ],
      });
    }
    function commandFor(m) {
      const t = (st.data.threads.find((x) => x.id === m.threadId) || {});
      return (
        'اقرأ صندوقك في جسر Second Brain (second_brain_bridge_inbox) لمشروع «' + (t.projectName || m.projectId) + '»، الخيط «' + (t.title || m.threadTitle) + '» (' + m.threadId + ')، ' +
        'واعمل على الجولة رقم ' + m.seq + ' (' + m.id + ')' + (m.charterVersion ? ' وفق الضوابط v' + m.charterVersion : '') +
        '، ثم أرسل ردّك أو تقريرك بـ second_brain_bridge_submit.'
      );
    }

    // ===================== بانتظار موافقتك =====================
    function renderQueue() {
      const q = st.data.queue;
      queueList.replaceChildren(
        ...(q.length
          ? q.map((m) => {
              const body = textarea(m.body, Math.min(16, Math.max(5, m.body.split('\n').length + 1)));
              const note = input('', { placeholder: 'ملاحظة القائد (اختيارية مع الاعتماد، ومطلوبة مع الإرجاع)', maxlength: '4000' });
              const awaiting = m.status === 'awaiting_endorsement';
              return el('div', {
                className: 'list-item',
                attrs: { 'data-message': m.id },
                children: [
                  head(m),
                  awaiting ? el('p', { className: 'small muted', text: '⏳ تنتظر توصية المشرف (النمط ب). يمكنك الاعتماد الآن بلا انتظارها.' }) : null,
                  endorsementBox(m, () => {
                    body.value = m.endorsement.suggestedBody;
                    h.toast('✍️ طُبّق نص المشرف في الخانة. راجعه ثم اعتمد.', 'ok');
                  }),
                  refsLine(m.refs),
                  body,
                  note,
                  el('div', {
                    className: 'card-actions',
                    children: [
                      h.button(awaiting ? '✅ اعتماد بلا توصية' : '✅ اعتماد وإرسال', 'btn-primary btn-sm', (e) =>
                        h.busy(e.currentTarget, async () => {
                          const d = await h.api('/api/bridge/messages/approve', { id: m.id, body: body.value !== m.body ? body.value : undefined, note: note.value });
                          h.toast(d.messageAr, 'ok');
                          await load();
                        })
                      ),
                      h.button('↩️ إرجاع بملاحظة', 'btn-ghost btn-sm', (e) =>
                        h.busy(e.currentTarget, async () => {
                          if (!note.value.trim()) throw new Error('اكتب ملاحظتك للمرسِل أولاً.');
                          const d = await h.api('/api/bridge/messages/return', { id: m.id, note: note.value });
                          h.toast(d.messageAr, 'ok');
                          await load();
                        })
                      ),
                    ],
                  }),
                ],
              });
            })
          : [el('p', { className: 'muted small', text: 'لا شيء ينتظر موافقتك.' })])
      );
    }

    // ===================== الخيوط =====================
    function levelsLine(t) {
      return 'القائد التقني: ' + t.leadName + ' · المشرف: ' + (t.supervisorName || '—') + ' · المنفّذون: ' + t.executorNames.join('، ');
    }
    function renderThreads() {
      // 5.3.0: المغلقة تُخفى تحت «📦 المؤرشفة»، والمحذوفة لا تصل من الخادم أصلاً
      const list = st.data.threads.filter((t) => t.status !== 'closed');
      const archived = st.data.threads.filter((t) => t.status === 'closed');
      const card = (t) =>
              el('div', {
                className: 'list-item' + (t.id === st.threadId ? ' is-selected' : ''),
                children: [
                  el('div', {
                    className: 'row',
                    children: [
                      el('div', {
                        children: [
                          el('strong', { text: t.title }),
                          el('span', { className: 'small muted', text: ' · ' + t.projectName }),
                          t.direct ? el('span', { className: 'badge ok', text: ' 💬 مباشر' }) : el('span', { className: 'badge', text: ' النمط ' + (t.mode === 'A' ? '(أ)' : '(ب)') }),
                          t.status === 'closed' ? el('span', { className: 'badge danger', text: ' مغلق' }) : null,
                        ],
                      }),
                      h.button('فتح', 'btn-ghost btn-sm', () => openThread(t.id)),
                    ],
                  }),
                  el('p', { className: 'small muted', text: t.direct ? 'المشاركون: ' + [t.leadName].concat(t.executorNames).join('، ') : levelsLine(t) }),
                  el('p', { className: 'small muted', text: (t.direct ? '' : 'الضوابط: ' + (t.charterVersion ? 'v' + t.charterVersion : 'لم تُكتب') + ' · تنتظر التوصية: ' + t.counts.awaiting + ' · ') + 'تنتظرك: ' + t.counts.pending + ' · وصلت: ' + t.counts.approved }),
                ],
              });
      threadsList.replaceChildren(
        ...(list.length
          ? list.map(card)
          : [el('p', { className: 'muted small', text: 'لا خيوط مفتوحة. الوكيل يرسل مباشرة بلا خيط (بالمشروع والمستلم)، فيُنشأ «💬 مباشر» للمشروع تلقائياً. أو أنشئ خيطاً بمستويات لعمل كبير.' })]),
        ...(archived.length ? [el('details', { children: [el('summary', { className: 'small', text: '📦 المؤرشفة (' + archived.length + ')' }), el('div', { className: 'list', children: archived.map(card) })] })] : [])
      );
    }

    function levelsFields(t) {
      const writers = st.data.agents.filter((a) => a.capability === 'write');
      return {
        lead: selectOf(agentOptions(), t ? t.lead : undefined),
        supervisor: selectOf(agentOptions(null, true), t ? t.supervisor || '' : ''),
        executors: checks(writers, t ? t.executors : []),
      };
    }

    function renderThreadForm() {
      const d = st.data;
      if (!d.agents.length) {
        threadForm.replaceChildren(el('p', { className: 'small muted', text: 'سجّل وكيلاً واحداً على الأقل أولاً: ⚙️ الإعدادات ← 🔌 الربط والوكلاء.' }));
        return;
      }
      const project = selectOf(d.projects.map((p) => ({ value: p.id, label: p.name })));
      const title = input('', { maxlength: '200', placeholder: 'مثل: 3.4 المهام والأهداف' });
      const f = levelsFields(null);
      const mode = selectOf([{ value: 'A', label: '(أ) كل شيء يمرّ عليّ' }, { value: 'B', label: '(ب) المشرف يوصي وأنا أعتمد' }], d.defaultMode);
      const charter = textarea('', 5);
      charter.placeholder = 'الضوابط الأولى (اختيارية): القوانين التي يلتزم بها الوكلاء في هذا الخيط';
      const submit = el('button', { className: 'btn btn-primary', text: '➕ إنشاء الخيط', attrs: { type: 'submit' } });
      threadForm.replaceChildren(
        labeled('المشروع', project),
        labeled('العنوان', title),
        labeled('القائد التقني', f.lead),
        labeled('المشرف (مطلوب للنمط ب)', f.supervisor),
        el('div', { children: [el('span', { className: 'small', text: 'المنفّذون (صلاحية كتابة)' }), f.executors] }),
        labeled('نمط الاعتماد', mode),
        labeled('الضوابط', charter),
        submit
      );
      threadForm.onsubmit = (ev) => {
        ev.preventDefault();
        h.busy(submit, async () => {
          const r = await h.api('/api/bridge/threads/create', { projectId: project.value, title: title.value, lead: f.lead.value, supervisor: f.supervisor.value || null, executors: checked(f.executors), mode: mode.value, charter: charter.value });
          h.toast(r.messageAr, 'ok');
          st.threadId = r.thread.id;
          await load();
        });
      };
    }

    async function openThread(id) {
      st.threadId = id;
      renderThreads();
      await loadThread();
      detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    async function loadThread() {
      if (!st.threadId) {
        detail.hidden = true;
        detail.replaceChildren();
        return;
      }
      let d;
      try {
        d = await h.api('/api/bridge/thread?id=' + encodeURIComponent(st.threadId));
      } catch (err) {
        st.threadId = null;
        detail.hidden = true;
        return;
      }
      const t = d.thread;
      const f = levelsFields(t);
      const title = input(t.title, { maxlength: '200' });
      const saveLevels = h.button('💾 حفظ المستويات', 'btn-ghost btn-sm', (e) =>
        h.busy(e.currentTarget, async () => {
          const r = await h.api('/api/bridge/threads/update', { id: t.id, title: title.value, lead: f.lead.value, supervisor: f.supervisor.value || '', executors: checked(f.executors) });
          h.toast(r.messageAr, 'ok');
          await load();
        })
      );
      const modeBtn = (mode, label) => {
        const b = h.button(label, t.mode === mode ? 'btn-primary btn-sm' : 'btn-ghost btn-sm', (e) =>
          h.busy(e.currentTarget, async () => {
            const r = await h.api('/api/bridge/threads/mode', { id: t.id, mode: mode });
            h.toast(r.messageAr, 'ok');
            await load();
          })
        );
        if (mode === 'B' && !t.supervisor) {
          b.disabled = true;
          b.title = 'النمط (ب) يتطلب مشرفاً في الخيط';
        }
        b.setAttribute('aria-pressed', String(t.mode === mode));
        return b;
      };
      const statusBtn = h.button(t.status === 'open' ? '🔒 إغلاق الخيط' : '🔓 إعادة فتحه', 'btn-ghost btn-sm', (e) =>
        h.busy(e.currentTarget, async () => {
          await h.api('/api/bridge/threads/update', { id: t.id, status: t.status === 'open' ? 'closed' : 'open' });
          await load();
        })
      );
      // 5.3.0: «🗑️ حذف الخيط» بكلمة المرور الرئيسية (خيوط التجربة مثلاً)
      const deleteBtn = h.button('🗑️ حذف الخيط', 'btn-ghost btn-sm', async (e) => {
        if (!window.confirm('حذف الخيط «' + t.title + '» بكل جولاته من كل أجهزتك؟ لا يُتراجع عن ذلك.')) return;
        const b = e.currentTarget;
        b.disabled = true;
        try {
          const r = await h.api('/api/bridge/threads/delete', { id: t.id });
          h.toast(r.messageAr, 'ok', 8000);
          st.threadId = null;
          await load();
          loadThread();
        } catch (err) {
          if (err.data && err.data.needsSettingsAuth && h.askPassword) {
            h.toast('🔐 أدخل كلمة المرور الرئيسية، ثم اضغط «🗑️ حذف الخيط» مرة أخرى.', 'ok', 9000);
            h.askPassword();
          } else h.toast('❌ ' + err.message, 'error');
        } finally {
          b.disabled = false;
        }
      });
      const current = d.charters[0] || null;
      const charterText = textarea(current ? current.body : '', 6);
      const charterSave = h.button('💾 حفظ كإصدار جديد', 'btn-ghost btn-sm', (e) =>
        h.busy(e.currentTarget, async () => {
          const r = await h.api('/api/bridge/charter', { threadId: t.id, body: charterText.value });
          h.toast(r.messageAr, 'ok');
          await load();
        })
      );
      const members = [t.lead].concat(t.supervisor ? [t.supervisor] : [], t.executors).filter((x, i, a) => a.indexOf(x) === i);
      const dirTo = checks(members.map((id) => ({ id: id, nameAr: agentName(id) })), []);
      const dirBody = textarea('', 3);
      dirBody.placeholder = 'توجيهك إلى الوكلاء المختارين (يُعتمد فوراً)';
      const dirSend = h.button('✍️ إرسال التوجيه', 'btn-ghost btn-sm', (e) =>
        h.busy(e.currentTarget, async () => {
          const r = await h.api('/api/bridge/directive', { threadId: t.id, to: checked(dirTo), body: dirBody.value });
          h.toast(r.messageAr, 'ok');
          await load();
        })
      );
      detail.hidden = false;
      detail.replaceChildren(
        el('div', { className: 'row', children: [el('h2', { text: '🧵 ' + t.title + ' · ' + t.projectName }), h.button('✕ إغلاق', 'btn-ghost btn-sm', () => { st.threadId = null; renderThreads(); loadThread(); })] }),
        el('p', { className: 'small muted', text: '⚡ السؤال والجواب والتقرير تصل مباشرة، والخطة والضوابط والمراجعة تنتظر اعتمادك.' }),
        el('div', { className: 'row', children: [t.direct ? el('span', { className: 'small', text: '💬 خيط مباشر: يتّسع تلقائياً بمن يُراسَل فيه.' }) : el('div', { className: 'card-actions', children: [el('span', { className: 'small', text: 'نمط الاعتماد: ' }), modeBtn('A', '(أ) كل شيء يمرّ عليّ'), modeBtn('B', '(ب) المشرف يوصي')] }), el('div', { className: 'card-actions', children: [statusBtn, deleteBtn] })] }),
        el('details', { children: [el('summary', { text: '👥 المستويات: ' + levelsLine(t) }), el('div', { className: 'stack bridge-form', children: [labeled('العنوان', title), labeled('القائد التقني', f.lead), labeled('المشرف', f.supervisor), el('div', { children: [el('span', { className: 'small', text: 'المنفّذون' }), f.executors] }), saveLevels] })] }),
        el('details', {
          children: [
            el('summary', { text: '📜 الضوابط ' + (current ? 'v' + current.version : '(لم تُكتب)') }),
            el('div', {
              className: 'stack',
              children: [charterText, charterSave].concat(
                d.charters.slice(1).map((c) => el('details', { children: [el('summary', { className: 'small muted', text: 'الإصدار v' + c.version + ' · ' + h.formatDate(c.createdAt) }), el('p', { className: 'small pre-wrap', text: c.body })] }))
              ),
            }),
          ],
        }),
        el('details', { children: [el('summary', { text: '✍️ توجيه من القائد' }), el('div', { className: 'stack', children: [dirTo, dirBody, dirSend] })] }),
        el('h3', { text: '🕰️ الجولات' }),
        el('div', {
          className: 'list',
          children: d.messages.length
            ? d.messages
                .slice()
                .reverse()
                .map((m) =>
                  el('div', {
                    className: 'list-item',
                    children: [
                      head(m),
                      endorsementBox(m, null),
                      m.commanderNote ? el('p', { className: 'small', text: '🗒️ ملاحظة القائد: ' + m.commanderNote }) : null,
                      refsLine(m.refs),
                      el('p', { className: 'small pre-wrap bridge-body', attrs: { dir: 'auto' }, text: m.body }),
                      m.originalBody !== null ? el('details', { children: [el('summary', { className: 'small muted', text: '✏️ عدّلها القائد: النص الأصلي' }), el('p', { className: 'small pre-wrap muted', attrs: { dir: 'auto' }, text: m.originalBody })] }) : null,
                      m.status === 'approved'
                        ? el('p', { className: 'small muted', text: 'قرأها: ' + (m.readByNames.length ? m.readByNames.join('، ') : '—') + ' · ردّ عليها: ' + (m.answeredByNames.length ? m.answeredByNames.join('، ') : '—') })
                        : null,
                      m.status === 'approved' ? el('div', { className: 'card-actions', children: [h.button('📋 نسخ أمر الاستدعاء', 'btn-ghost btn-sm', () => copyText(commandFor(m)))] }) : null,
                    ],
                  })
                )
            : [el('p', { className: 'muted small', text: 'لا جولات بعد. اطلب من القائد التقني أن يبدأ: «اقرأ صندوقك في جسر Second Brain واكتب الخطة».' })],
        })
      );
    }

    // ===================== الوكلاء =====================
    function renderAgents() {
      const list = st.data.agents;
      agentsList.replaceChildren(
        ...(list.length
          ? list.map((a) => {
              const seen = a.lastSeen;
              const canAdopt = seen && seen.client && seen.client !== a.expectedClient;
              return el('div', {
                className: 'list-item',
                children: [
                  el('div', {
                    className: 'row',
                    children: [
                      el('div', {
                        children: [
                          el('strong', { text: a.nameAr }),
                          el('bdi', { className: 'mono muted small', attrs: { dir: 'ltr' }, text: ' ' + a.id }),
                          el('span', { className: a.enabled ? 'badge ok' : 'badge danger', text: a.enabled ? ' مفعّل' : ' معطّل' }),
                          el('span', { className: 'badge', text: a.capability === 'write' ? ' يكتب كوداً' : ' يقرأ ويراجع' }),
                        ],
                      }),
                      h.button('✏️ تعديل', 'btn-ghost btn-sm', () => editAgent(a)),
                    ],
                  }),
                  el('p', { className: 'small muted', text: a.harnessAr + (a.model ? ' · ' + a.model : '') + (a.device ? ' · ' + a.device : '') }),
                  el('p', { className: 'small', text: a.expectedClient ? 'البرنامج المتوقع: ' + a.expectedClient : '⚠️ لم يُحدَّد اسم البرنامج بعد: أدوات الجسر مرفوضة له حتى تعتمده.' }),
                  seen ? el('p', { className: 'small muted', text: 'آخر ظهور: ' + (seen.client || 'بلا اسم') + (seen.version ? ' ' + seen.version : '') + (seen.device ? ' · على «' + seen.device + '»' : '') + ' · ' + h.formatDate(seen.at) + (seen.accepted ? ' · ✅ قُبل' : ' · ⛔ رُفض') }) : el('p', { className: 'small muted', text: 'لم يتصل بالجسر بعد.' }),
                  canAdopt
                    ? h.button('✅ اعتماد «' + seen.client + '» برنامجاً لهذا الوكيل', 'btn-primary btn-sm', (e) =>
                        h.busy(e.currentTarget, async () => {
                          const r = await h.api('/api/bridge/agents/adopt', { id: a.id });
                          h.toast(r.messageAr, 'ok');
                          await load();
                        })
                      )
                    : null,
                  a.ollamaLaunch
                    ? el('details', {
                        children: [
                          el('summary', { className: 'small', text: '🦙 تشغيل هذا الوكيل (Claude Code على Ollama)' }),
                          el('p', { className: 'small muted', text: 'افتح PowerShell أو Terminal في مجلد المشروع الذي يعمل عليه، والصق هذا السطر. يشغّل Claude Code على نموذج Ollama بملف MCP مستقل فيه معرّف هذا الوكيل وحده، فلا يأخذ معرّف Claude الحقيقي. والملف يُكتب عند حفظ الوكيل.' }),
                          el('pre', { className: 'mono small pre-wrap', attrs: { dir: 'ltr' }, text: a.ollamaLaunch.command }),
                          h.button('📋 نسخ سطر التشغيل', 'btn-ghost btn-sm', () => copyText(a.ollamaLaunch.command)),
                          el('p', { className: 'small muted', text: 'النموذج من حقل «النموذج» (مثل qwen3:4b)، ونزّله أولاً: ollama pull <الاسم>. واسم البرنامج المتوقع: claude-code.' }),
                          el('p', { className: 'small', text: '⚠️ يحتاج نافذة سياق 24 ألفاً على الأقل (تعليمات Claude Code طويلة، وبالنافذة الافتراضية يُقص السؤال فلا يراه النموذج)، ونموذجاً يتسع مع نافذته في ذاكرة الكرت. اصنع نسخة بنافذة أكبر بملف Modelfile فيه سطران: FROM <النموذج> و PARAMETER num_ctx 24576، ثم ollama create <اسم جديد> -f Modelfile. على كرت 4 غيغابايت لم يُكمل سؤالاً بسيطاً في 10 دقائق (4.10.0): المكتبي (24 غيغابايت) هو المكان المناسب.' }),
                        ],
                      })
                    : null,
                  el('details', {
                    children: [
                      el('summary', { className: 'small', text: '🧩 سطر إعداد MCP لهذا الوكيل' }),
                      el('p', { className: 'small muted', text: 'في إعداد MCP لبرنامج هذا الوكيل (~/.claude.json لـ Claude Code، أو ~/.gemini/config/mcp_config.json لـ Antigravity 2.0، ومساره الدقيق من زر «Copy Config File Path» في Customizations ← Installed ← MCP Servers)، اجعل خادم second-brain بهذا الشكل، ثم أعد تشغيل البرنامج. المعرّف بعد --agent هو ما يعرّف الوكيل.' }),
                      a.harness === 'claude-code-ollama' ? el('p', { className: 'small', text: '⚠️ لا تضع هذا في ~/.claude.json: Claude Code على Ollama يقرأ إعداد Claude Code نفسه. استعمل سطر التشغيل أعلاه (ملفه المستقل جاهز).' }) : null,
                      el('pre', { className: 'mono small pre-wrap', attrs: { dir: 'ltr' }, text: a.mcp.json }),
                      h.button('📋 نسخ', 'btn-ghost btn-sm', () => copyText(a.mcp.json)),
                    ],
                  }),
                ],
              });
            })
          : [el('p', { className: 'muted small', text: 'لا وكلاء بعد. ابدأ بـ Claude Code و Antigravity.' })])
      );
    }

    function editAgent(a) {
      st.editingAgent = a || null;
      renderAgentForm();
      const det = agentsHome.querySelector('#bridgeAgentDetails');
      if (det) {
        det.open = true;
        det.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }

    function renderAgentForm() {
      const a = st.editingAgent;
      const id = input(a ? a.id : '', { maxlength: '40', dir: 'ltr', placeholder: 'مثل: claude-laptop' });
      if (a) id.disabled = true;
      const nameAr = input(a ? a.nameAr : '', { maxlength: '60', placeholder: 'مثل: Claude على اللابتوب' });
      const harness = selectOf(st.data.harnesses.map((x) => ({ value: x.id, label: x.labelAr })), a ? a.harness : 'claude-code');
      const model = input(a ? a.model : '', { maxlength: '80', dir: 'ltr', placeholder: 'مثل: Opus، أو Gemini، أو qwen2.5-coder:32b' });
      const device = input(a ? a.device : '', { maxlength: '60', placeholder: 'مثل: Asus-Windows' });
      const capability = selectOf([{ value: 'write', label: 'يكتب كوداً (يصلح منفّذاً)' }, { value: 'read', label: 'يقرأ ويراجع فقط' }], a ? a.capability : 'write');
      const client = input(a ? a.expectedClient : '', { maxlength: '80', dir: 'ltr', placeholder: 'مثل: claude-code (أو اتركه واعتمده من «آخر ظهور»)' });
      const enabled = el('input', { attrs: { type: 'checkbox' } });
      enabled.checked = a ? a.enabled : true;
      const submit = el('button', { className: 'btn btn-primary', text: a ? '💾 حفظ التعديل' : '➕ إضافة الوكيل', attrs: { type: 'submit' } });
      agentForm.replaceChildren(
        labeled('المعرّف (لا يتغيّر بعد الإضافة)', id),
        labeled('الاسم', nameAr),
        labeled('البرنامج', harness),
        labeled('النموذج', model),
        labeled('الجهاز', device),
        labeled('الصلاحية', capability),
        labeled('اسم البرنامج في clientInfo', client),
        el('label', { className: 'check', children: [enabled, el('span', { text: ' مفعّل' })] }),
        el('div', { className: 'card-actions', children: [submit, a ? h.button('إلغاء التعديل', 'btn-ghost btn-sm', () => editAgent(null)) : null] })
      );
      agentForm.onsubmit = (ev) => {
        ev.preventDefault();
        h.busy(submit, async () => {
          const r = await h.api('/api/bridge/agents/save', { id: id.value.trim(), nameAr: nameAr.value, harness: harness.value, model: model.value, device: device.value, capability: capability.value, expectedClient: client.value, enabled: enabled.checked });
          h.toast(r.messageAr, 'ok');
          st.editingAgent = null;
          await load();
        });
      };
    }

    // ===================== التحميل =====================
    async function load() {
      st.data = await h.api('/api/bridge/state');
      summary.textContent = st.data.summaryAr + (st.data.unreadable ? ' ⚠️ ' + st.data.unreadable + ' سجل لا يُقرأ.' : '');
      modeSelect.value = st.data.defaultMode;
      renderQueue();
      renderThreads();
      renderThreadForm();
      renderAgents();
      if (!agentForm.childElementCount || !st.editingAgent) renderAgentForm();
      await loadThread();
      if (h.onState) h.onState(st.data);
      return st.data;
    }

    function clear() {
      st.data = null;
      st.threadId = null;
      st.editingAgent = null;
      [queueList, threadsList, threadForm, agentsList, agentForm].forEach((n) => n.replaceChildren());
      detail.replaceChildren();
      detail.hidden = true;
      summary.textContent = '';
    }

    return { load: load, clear: clear };
  }

  window.SBBridgeView = { create: create };
})();
