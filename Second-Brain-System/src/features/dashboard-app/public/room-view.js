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
      const ho = d.handoff;
      const handoff = el('div', {
        className: 'card room-card',
        children: [
          el('h2', { text: '🧭 أين وصلنا' }),
          ho
            ? el('div', {
                children: [
                  el('div', { className: 'progress', attrs: { role: 'progressbar', 'aria-valuenow': String(ho.percent), 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-label': 'نسبة الإنجاز' }, children: [(() => { const bar = el('span'); bar.style.width = ho.percent + '%'; return bar; })()] }),
                  el('p', { className: 'pre-wrap', text: ho.summaryAr }),
                  el('p', { className: 'small muted', text: 'آخر تحديث: ' + h.formatDate(ho.at) + ' · ' + ho.device + (ho.here ? '' : ' · تُنفَّذ على «' + ho.runDevice + '»') }),
                  el('div', {
                    className: 'card-actions',
                    children: [
                      ho.canContinueHere ? h.button('▶️ أكمل من هنا', 'btn-primary btn-sm', (e) => continueTask(ho.taskId, e.currentTarget)) : null,
                      ho.canMerge ? h.button('🔀 ادمج في «' + (ho.baseBranch || 'الرئيسي') + '»', 'btn-primary btn-sm', (e) => mergeTaskUi(ho.taskId, ho.baseBranch, ho.branch, e.currentTarget)) : null,
                      h.button('🛠 افتح المهمة', 'btn-ghost btn-sm', () => openTaskPanel(ho.taskId)),
                    ],
                  }),
                ],
              })
            : el('p', { className: 'small muted', text: 'تظهر هنا خلاصة دقيقة بعد كل خطوة عمل: ماذا رُفع، وعلى أي فرع، ومتى، وما التالي. يكتبها «مدير العمل» حين تبدأ أول مهمة.' }),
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
          className: 'task-item' + (t.status === 'waiting' ? ' is-waiting' : ''),
          children: [
            h.button('🛠 ' + t.title, 'btn-ghost btn-sm room-link', () => openTaskPanel(t.id)),
            el('div', { className: 'small', text: t.statusAr + (t.branch ? ' · ' + t.branch : '') + ' · ' + t.runDevice.name }),
            t.statusNoteAr && t.status !== 'done' ? el('div', { className: 'small muted', text: t.statusNoteAr }) : null,
            el('div', { className: 'small muted', text: t.rolesAr }),
            el('div', {
              className: 'card-actions',
              children: [
                t.status === 'waiting' ? h.button('✋ قرارك', 'btn-primary btn-sm', () => openTaskPanel(t.id)) : null,
                (t.status === 'ready' || t.status === 'stopped') && t.here ? h.button(t.steps.length ? '▶️ أكمل' : '▶️ شغّل', 'btn-primary btn-sm', (e) => startTask(t.id, e.currentTarget)) : null,
                (t.status === 'ready' || t.status === 'stopped') && !t.here ? h.button('📡 شغّل على «' + t.runDevice.name + '»', 'btn-primary btn-sm', (e) => startRemote(t.id, t.runDevice.name, e.currentTarget)) : null,
                (t.status === 'ready' || t.status === 'stopped') && !t.here && t.steps.length ? h.button('▶️ أكمل من هنا', 'btn-ghost btn-sm', (e) => continueTask(t.id, e.currentTarget)) : null,
                t.status === 'running' ? h.button('⏹️ أوقف', 'btn-ghost btn-sm', (e) => stopTask(t.id, e.currentTarget)) : null,
                t.status === 'done' && !t.merged ? h.button('🔀 ادمج', 'btn-ghost btn-sm', (e) => mergeTaskUi(t.id, t.baseBranch, t.branch, e.currentTarget)) : null,
                t.status !== 'done' && t.status !== 'cancelled'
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
            }),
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

    // ===================== 5.6.0: مدير العمل =====================

    /** الخيارات الثلاثة للتغييرات غير المودَعة (القرار 11)، في صندوق داخل نافذة */
    function showDirtyChoice(box, err, retry, cancel) {
      const d = err.data.dirty;
      box.hidden = false;
      box.replaceChildren(
        el('p', { text: '⚠️ ' + err.message }),
        el('ul', { className: 'plain-list small', children: d.files.map((f) => el('li', { className: 'mono', text: f })) }),
        el('div', {
          className: 'card-actions',
          children: [
            h.button('💾 أودِعها أولاً (في «' + d.branch + '»، بلا رفع)', 'btn-primary btn-sm', () => retry('commit')),
            h.button('📦 احفظها جانباً وابدأ', 'btn-ghost btn-sm', () => retry('stash')),
            h.button('إلغاء', 'btn-ghost btn-sm', cancel),
          ],
        })
      );
    }

    async function startTask(id, btn, dirtyAction, box) {
      if (btn) btn.disabled = true;
      try {
        const r = await h.api('/api/room/task/start', { id: id, dirtyAction: dirtyAction || null });
        h.toast(r.messageAr, 'ok', 8000);
        h.onTaskChanged();
        return true;
      } catch (err) {
        if (err.data && err.data.needsDirtyChoice) {
          const target = box || openNoticeDialog('تغييرات غير مودَعة');
          showDirtyChoice(target, err, (action) => startTask(id, null, action, target), () => target.closest('dialog') && target.closest('dialog').close());
        } else h.toast('❌ ' + err.message, 'error');
        return false;
      } finally {
        if (btn) btn.disabled = false;
      }
    }

    /** 5.7.0: «▶️ أكمل من هنا»: يجلب الفرع وينقل المهمة إلى هذا الجهاز */
    async function continueTask(id, btn, dirtyAction, box) {
      if (btn) btn.disabled = true;
      try {
        const r = await h.api('/api/room/task/continue', { id: id, dirtyAction: dirtyAction || null });
        h.toast(r.messageAr, 'ok', 8000);
        h.onTaskChanged();
        return true;
      } catch (err) {
        if (err.data && err.data.needsDirtyChoice) {
          const target = box || openNoticeDialog('تغييرات غير مودَعة');
          showDirtyChoice(target, err, (action) => continueTask(id, null, action, target), () => target.closest('dialog') && target.closest('dialog').close());
        } else h.toast('❌ ' + err.message, 'error', 10000);
        return false;
      } finally {
        if (btn) btn.disabled = false;
      }
    }

    /** 5.7.0: «🔀 ادمج في الرئيسي» بعد الاعتماد النهائي، بتأكيد */
    async function mergeTaskUi(id, base, branch, btn) {
      if (!window.confirm('دمج ' + branch + ' في «' + (base || 'الرئيسي') + '» ورفعه إلى المستودع البعيد؟ هذا يغيّر الفرع الرئيسي لمشروعك.')) return false;
      if (btn) btn.disabled = true;
      try {
        h.toast((await h.api('/api/room/task/merge', { id: id })).messageAr, 'ok', 10000);
        h.onTaskChanged();
        return true;
      } catch (err) {
        h.toast('❌ ' + err.message, 'error', 12000);
        return false;
      } finally {
        if (btn) btn.disabled = false;
      }
    }

    /** 5.8.0: كلمة المرور الرئيسية في نافذة (التشغيل على جهاز آخر يعدّل كوداً هناك) */
    function askPassword(title, textAr) {
      return new Promise((resolve) => {
        const dlg = el('dialog', { className: 'task-dialog', attrs: { 'aria-label': title } });
        const input = el('input', { attrs: { type: 'password', autocomplete: 'current-password', 'aria-label': 'كلمة المرور الرئيسية', required: '' } });
        let value = null;
        const ok = h.button('📡 أرسل', 'btn-primary', () => {
          if (!input.value) return input.focus();
          value = input.value;
          dlg.close();
        });
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') ok.click();
        });
        dlg.replaceChildren(el('h2', { text: title }), el('p', { className: 'small', text: textAr }), el('label', { text: 'كلمة المرور الرئيسية', children: [input] }), el('div', { className: 'card-actions', children: [ok, h.button('إلغاء', 'btn-ghost', () => dlg.close())] }));
        dlg.addEventListener('close', () => {
          dlg.remove();
          resolve(value);
        });
        document.body.appendChild(dlg);
        dlg.showModal();
        input.focus();
      });
    }

    /** 5.8.0: «📡 شغّل على الجهاز الآخر»: أمر موقّع بعد كلمة المرور */
    async function startRemote(id, deviceName, btn) {
      const pw = await askPassword('📡 التشغيل على «' + deviceName + '»', 'يصل أمر موقّع إلى «' + deviceName + '» فيشغّل المهمة هناك في نسخته من المشروع (يعدّل كوداً)، والخطوات تصلك في الغرفة. يجب أن يكون البرنامج يعمل عليه.');
      if (!pw) return false;
      if (btn) btn.disabled = true;
      try {
        const r = await h.api('/api/room/task/start', { id: id, masterPassword: pw });
        h.toast(r.messageAr, r.ok ? 'ok' : 'error', 10000);
        h.onTaskChanged();
        return true;
      } catch (err) {
        h.toast('❌ ' + err.message, 'error', 10000);
        return false;
      } finally {
        if (btn) btn.disabled = false;
      }
    }

    async function stopTask(id, btn) {
      if (btn) btn.disabled = true;
      try {
        h.toast((await h.api('/api/room/task/stop', { id: id })).messageAr, 'ok');
        h.onTaskChanged();
      } catch (err) {
        h.toast('❌ ' + err.message, 'error');
      } finally {
        if (btn) btn.disabled = false;
      }
    }

    /** نافذة صغيرة بصندوق فارغ (لخيارات التغييرات حين تأتي من القائمة الجانبية) */
    function openNoticeDialog(title) {
      const dlg = el('dialog', { className: 'task-dialog', attrs: { 'aria-label': title } });
      const box = el('div', { className: 'card dirty-box' });
      dlg.replaceChildren(el('h2', { text: title }), box);
      dlg.addEventListener('close', () => dlg.remove());
      document.body.appendChild(dlg);
      dlg.showModal();
      return box;
    }

    /** نص طويل قابل للطي */
    function longText(text) {
      const t = String(text || '');
      if (t.length <= 900) return el('div', { className: 'step-text', text: t });
      const d = el('details', { className: 'step-text' });
      d.append(el('summary', { text: t.slice(0, 400) + '… (اقرأ الكل)' }), el('div', { text: t }));
      return d;
    }

    function stepCard(task, s, here) {
      const head = s.roleAr + ' · ' + s.engineAr + ' · ' + s.device + ' · ' + h.formatDate(s.startedAt);
      const status = { running: '⚙️ تعمل', done: '', failed: '❌ تعثّرت', stopped: '⏸️ متوقفة' }[s.status];
      return el('li', {
        className: 'step-card card' + (task.waiting && task.waiting.stepId === s.id ? ' is-waiting' : ''),
        children: [
          el('div', { className: 'step-head', children: [el('strong', { text: head }), status ? el('span', { className: 'small', text: ' ' + status }) : null] }),
          s.noteAr ? el('div', { className: 'small muted', text: '📌 ' + s.noteAr }) : null,
          s.text ? longText(s.text) : null,
          s.verdict ? el('div', { className: 'small ' + (s.verdict.accepted ? 'ok' : 'warn'), text: s.verdict.accepted ? '✅ الحكم: مقبول' : '↩️ الحكم: يحتاج تعديلاً' }) : null,
          s.files.length
            ? el('div', {
                className: 'small',
                children: [
                  el('span', { text: '📁 ' + s.files.length + ' ملفاً: ' + s.files.slice(0, 6).join('، ') + (s.files.length > 6 ? '…' : '') + ' ' }),
                  s.commit ? h.button('عرض الفرق', 'btn-ghost btn-sm', () => showDiff(task.id, s.id)) : null,
                ],
              })
            : null,
          s.denials.length ? el('div', { className: 'small warn', text: '🛡️ مُنع: ' + s.denials.join('؛ ') }) : null,
          s.errorAr ? el('div', { className: 'small warn', text: '⚠️ ' + s.errorAr }) : null,
          s.decision ? el('div', { className: 'small muted', text: (s.decision.kind === 'approve' ? '✅ اعتمدتها' : '↩️ أعدتها') + (s.decision.noteAr ? ': ' + s.decision.noteAr : '') }) : null,
        ],
      });
    }

    async function showDiff(id, stepId) {
      try {
        const r = await h.api('/api/room/task/diff?id=' + encodeURIComponent(id) + '&stepId=' + encodeURIComponent(stepId));
        const dlg = el('dialog', { className: 'task-dialog diff-dialog', attrs: { 'aria-label': 'الفرق' } });
        dlg.replaceChildren(el('h2', { text: 'عرض الفرق' }), el('pre', { className: 'diff mono', attrs: { dir: 'ltr' }, text: r.diff }), h.button('إغلاق', 'btn-ghost', () => dlg.close()));
        dlg.addEventListener('close', () => dlg.remove());
        document.body.appendChild(dlg);
        dlg.showModal();
      } catch (err) {
        h.toast('❌ ' + err.message, 'error');
      }
    }

    /** لوحة المهمة: الخطوات بطاقاتٍ، وقرارك حين تنتظرك. تتحدّث كل 4 ثوانٍ وهي مفتوحة */
    async function openTaskPanel(id) {
      const dlg = el('dialog', { className: 'task-dialog task-panel', attrs: { 'aria-label': 'المهمة' } });
      const body = el('div');
      dlg.replaceChildren(body);
      document.body.appendChild(dlg);
      let timer = null;
      let lastKey = '';
      let noteDraft = '';
      dlg.addEventListener('close', () => {
        clearInterval(timer);
        dlg.remove();
      });
      const render = async () => {
        let r;
        try {
          r = await h.api('/api/room/task?id=' + encodeURIComponent(id));
        } catch (err) {
          body.replaceChildren(el('p', { text: '❌ ' + err.message }), h.button('إغلاق', 'btn-ghost', () => dlg.close()));
          return;
        }
        const t = r.task;
        const key = t.updatedAt + t.status + t.statusNoteAr; // 5.8.2: تنبيه «لم تبدأ» يظهر بمرور الوقت وحده
        if (key === lastKey) return;
        lastKey = key;
        const noteBox = el('textarea', { attrs: { rows: '2', maxlength: '4000', placeholder: 'ملاحظتك (اختيارية مع الاعتماد، ومهمة مع الإعادة)' } });
        noteBox.value = noteDraft;
        noteBox.addEventListener('input', () => (noteDraft = noteBox.value));
        const decide = async (kind, btn) => {
          if (kind === 'redo' && !noteBox.value.trim() && !window.confirm('الإعادة بلا ملاحظة؟')) return;
          btn.disabled = true;
          try {
            const res = await h.api('/api/room/task/decide', { id: t.id, stepId: t.waiting.stepId, kind: kind, noteAr: noteBox.value });
            noteDraft = '';
            h.toast(res.messageAr, 'ok', 8000);
            h.onTaskChanged();
            lastKey = '';
            render();
          } catch (err) {
            btn.disabled = false;
            h.toast('❌ ' + err.message, 'error');
          }
        };
        const finalWait = t.waiting && t.waiting.kind === 'final';
        const actions =
          t.status === 'waiting'
            ? el('div', {
                className: 'card decide-box',
                children: [
                  el('p', { text: t.statusNoteAr }),
                  noteBox,
                  el('div', {
                    className: 'card-actions',
                    children: [
                      h.button(finalWait ? '✅ اعتمد نهائياً' : '✅ اعتمد', 'btn-primary', (e) => decide('approve', e.currentTarget)),
                      h.button(t.waiting.kind === 'plan' ? '↩️ أعد الخطة بملاحظة' : '↩️ أعد إلى المنفّذ بملاحظة', 'btn-ghost', (e) => decide('redo', e.currentTarget)),
                      h.button('⏹️ أوقف', 'btn-ghost', (e) => stopTask(t.id, e.currentTarget).then(() => ((lastKey = ''), render()))),
                      r.here ? null : h.button('📲 انقلها إلى هذا الجهاز', 'btn-ghost', (e) => continueTask(t.id, e.currentTarget).then(() => ((lastKey = ''), render()))),
                    ],
                  }),
                ],
              })
            : el('div', {
                className: 'card-actions',
                children: [
                  (t.status === 'ready' || t.status === 'stopped') && r.here ? h.button(t.steps.length ? '▶️ أكمل' : '▶️ شغّل', 'btn-primary', (e) => startTask(t.id, e.currentTarget, null, dirtyBox).then(() => ((lastKey = ''), render()))) : null,
                  (t.status === 'ready' || t.status === 'stopped') && !r.here ? h.button('📡 شغّل على «' + t.runDevice.name + '»', 'btn-primary', (e) => startRemote(t.id, t.runDevice.name, e.currentTarget).then(() => ((lastKey = ''), render()))) : null,
                  (t.status === 'ready' || t.status === 'stopped') && !r.here && t.steps.length ? h.button('▶️ أكمل من هنا', 'btn-ghost', (e) => continueTask(t.id, e.currentTarget, null, dirtyBox).then(() => ((lastKey = ''), render()))) : null,
                  t.status === 'running' ? h.button('⏹️ أوقف', 'btn-ghost', (e) => stopTask(t.id, e.currentTarget).then(() => ((lastKey = ''), render()))) : null,
                  t.status === 'done' && !t.merged ? h.button('🔀 ادمج في «' + (t.baseBranch || 'الرئيسي') + '»', 'btn-primary', (e) => mergeTaskUi(t.id, t.baseBranch, t.branch, e.currentTarget).then(() => ((lastKey = ''), render()))) : null,
                  t.status === 'done' && t.merged ? el('span', { className: 'small ok', text: '🔀 دُمجت في «' + t.baseBranch + '» (' + t.merged.commit.slice(0, 10) + ')' + (t.merged.pushed ? ' ورُفعت' : '') }) : null,
                ],
              });
        const dirtyBox = el('div', { className: 'card dirty-box', attrs: { hidden: '' } });
        const steps = t.steps.map((s) => stepCard(t, s, r.here));
        body.replaceChildren(
          ...[
          el('h2', { text: '🛠 ' + t.title }),
          el('p', { className: 'small', text: t.statusAr + ' · ' + (t.branch || 'بلا فرع بعد') + ' · ' + t.runDevice.name + ' · ' + (t.approvalMode === 'every_step' ? 'اعتماد كل خطوة' : 'اعتماد الخطة والنهاية') }),
          el('p', { className: 'small muted', text: t.rolesAr }),
          t.goal ? el('p', { className: 'small', text: '🎯 ' + t.goal }) : null,
          t.status !== 'waiting' && t.statusNoteAr ? el('p', { className: 'small muted', text: t.statusNoteAr }) : null,
          t.handoff ? el('details', { className: 'small', children: [el('summary', { text: '🧭 أين وصلنا · ' + t.handoff.percent + '%' }), el('p', { className: 'pre-wrap', text: t.handoff.summaryAr })] }) : null,
          steps.length ? el('ol', { className: 'plain-list steps', children: steps }) : el('p', { className: 'muted', text: 'لم تبدأ بعد: «▶️ شغّل» يبدأ بالتخطيط.' }),
          actions,
          dirtyBox,
          el('div', { className: 'card-actions', children: [h.button('إغلاق', 'btn-ghost', () => dlg.close())] }),
          ].filter(Boolean)
        );
        if (t.status === 'waiting') {
          const card = body.querySelector('.step-card.is-waiting');
          if (card) card.scrollIntoView({ block: 'nearest' });
        }
      };
      await render();
      dlg.showModal();
      timer = setInterval(render, 4000);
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
      // 5.8.0: نماذج المنفّذ المحلي من جهاز التنفيذ نفسه (Ollama المكتبي حين تختاره)
      const execLocalsFor = (id) => {
        const d = opts.devices.find((x) => x.id === id);
        if (!d || d.here) return locals;
        return (d.ollamaModels || []).map((m) => ['local:this-ollama:' + m, '🦙 ' + m + ' · Ollama على «' + d.name + '»']);
      };
      device.addEventListener('change', () => {
        const keep = exec.value;
        const fresh = engineSelect('التنفيذ', keep, [], execLocalsFor(device.value));
        exec.replaceChildren(...Array.from(fresh.options));
        exec.value = Array.from(exec.options).some((o) => o.value === keep) ? keep : exec.options[0].value;
      });
      const rolesBox = el('div', { className: 'form-grid', children: [el('label', { text: '📝 التخطيط', children: [plan] }), el('label', { text: '🔧 التنفيذ', children: [exec] }), el('label', { text: '🔍 المراجعة', children: [review] }), el('label', { text: '✅ التدقيق والخلاصة', children: [audit] }), el('label', { className: 'check span-2', children: [saveTeam, document.createTextNode(' احفظه فريقاً للمشروع')] })] });
      const syncTeam = () => {
        const custom = teamMode.value === 'task';
        [plan, exec, review, audit].forEach((s) => (s.disabled = !custom));
        saveTeam.disabled = !custom;
      };
      teamMode.addEventListener('change', syncTeam);
      syncTeam();
      const git = opts.git;
      const gitLine = el('p', { className: 'small ' + (git.problemAr ? 'warn' : 'muted'), text: git.problemAr ? '⚠️ ' + git.problemAr : '🌿 الفرع الحالي: ' + git.branch + (git.dirtyCount ? ' · ⚠️ ' + git.dirtyCount + ' تغييراً غير مودَع' : ' · نظيف') + (git.hasRemote ? '' : ' · بلا مستودع بعيد') + (git.defaultBranch && git.defaultBranch !== git.branch ? ' · المهمة الجديدة تتفرّع من «' + git.defaultBranch + '»' : '') });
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
          // 5.6.0: على هذا الجهاز تبدأ فوراً بالتخطيط، وتُفتح لوحتها
          const here = opts.devices.some((x) => x.here && x.id === r.task.runDevice.id);
          if (here && (await startTask(r.task.id))) openTaskPanel(r.task.id);
          // 5.8.0: على جهاز آخر: أمر موقّع بعد كلمة المرور
          if (!here && (await startRemote(r.task.id, r.task.runDevice.name))) openTaskPanel(r.task.id);
        } catch (err) {
          if (err.data && err.data.needsDirtyChoice) showDirtyChoice(dirtyBox, err, submit, () => dlg.close());
          else h.toast('❌ ' + err.message, 'error');
        }
      };
      const start = h.button('▶️ أنشئ وابدأ', 'btn-primary', (e) => {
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
        el('p', { className: 'small muted', text: 'تُنشأ المهمة في فرع خاص بها من الفرع الرئيسي (الذي لا يُمسّ)، ويبدأ الفريق بالتخطيط، ثم ينتظر اعتمادك للخطة قبل أي تعديل. وعلى جهاز آخر: يصله أمر موقّع بعد كلمة المرور، فينشئ الفرع ويعمل هناك.' }),
        el('div', { className: 'card-actions', children: [start, h.button('إغلاق', 'btn-ghost', () => dlg.close())] })
      );
      dlg.addEventListener('close', () => dlg.remove());
      document.body.appendChild(dlg);
      dlg.showModal();
      title.focus();
    }

    return {
      openTaskDialog: openTaskDialog,
      openTaskPanel: openTaskPanel,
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
