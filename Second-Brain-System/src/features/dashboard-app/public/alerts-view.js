/* ============================================================================
 * الملف: src/features/dashboard-app/public/alerts-view.js
 * Hint بالعربي: «🔔 التنبيهات» (4.6.0، docs/12 القسم 4.1)، للقائد وحده، بقواعد docs/18:
 *   - alertItem: تنبيه واحد بأهميته ونصه وجهازه ووقته وعدد تكراره، و«↗️ افتح» إلى مكانه، و«✅ نفّذ» لمستوى
 *     «تنفيذ بموافقة» وحده، و«✓ مقروء» و«🗃️ إخفاء». يُستعمل في نافذة الجرس وفي الصفحة.
 *   - create: صفحة التنبيهات بتبويبين (غير المقروء، والكل) و«تعليم الكل مقروءاً».
 *   - rulesCard: بطاقة «⚡ قواعد الأتمتة» في الإعدادات: مستوى كل قاعدة.
 *   كل نص عبر textContent، ولا إجراء بلا ضغطة القائد.
 *   h: { el, api, button, toast, busy, formatDate, panelTabs, openLink, onChange }
 * ============================================================================ */
'use strict';

(function () {
  // الأهمية بلون الحافة (info أزرق، warn كهرماني، danger أحمر)، والعنوان يحمل أيقونته من القاعدة
  const SEVERITY_AR = { info: 'معلومة', warn: 'تنبيه', danger: 'مهم جداً' };

  function alertItem(a, h, after) {
    const el = h.el;
    const acts = [];
    if (a.link && h.openLink) acts.push(h.button('↗️ افتح', 'btn-ghost btn-sm', () => (h.openLink(a.link), a.status === 'unread' ? h.api('/api/alerts/read', { id: a.id }).then(after, () => {}) : null)));
    if (a.action && a.status !== 'done' && a.status !== 'dismissed') {
      const act = h.button('✅ نفّذ: ' + a.action.labelAr, 'btn-primary btn-sm', () =>
        h.busy(act, async () => {
          const r = await h.api('/api/alerts/act', { id: a.id });
          h.toast(r.messageAr, 'ok');
          await after();
        })
      );
      act.title = 'لا يُنفَّذ شيء إلا بهذه الضغطة';
      acts.push(act);
    }
    if (a.status === 'unread') acts.push(h.button('✓ مقروء', 'btn-ghost btn-sm', (e) => h.busy(e.currentTarget, async () => (await h.api('/api/alerts/read', { id: a.id }), await after()))));
    if (a.status !== 'dismissed') acts.push(h.button('🗃️', 'btn-ghost btn-sm', (e) => h.busy(e.currentTarget, async () => (await h.api('/api/alerts/dismiss', { id: a.id }), await after())), { title: 'إخفاء' }));
    const meta = [h.formatDate(a.updatedAt), a.deviceName ? '🖥️ ' + a.deviceName : '', a.count > 1 ? '×' + a.count : '', a.status === 'done' ? '✅ نُفّذ' : '', a.level === 'watch' ? '👁️ مراقبة' : ''].filter(Boolean).join(' · ');
    return el('div', {
      className: 'alert-item sev-' + a.severity + (a.status === 'unread' ? ' is-unread' : ''),
      children: [
        el('div', { className: 'row', children: [el('strong', { text: a.titleAr, attrs: { title: SEVERITY_AR[a.severity] || '' } }), el('span', { className: 'small muted', text: meta })] }),
        a.bodyAr ? el('p', { className: 'small pre-wrap', text: a.bodyAr }) : null,
        acts.length ? el('div', { className: 'card-actions', children: acts }) : null,
      ].filter(Boolean),
    });
  }

  function create(root, h) {
    const el = h.el;
    const st = { data: null };
    const summary = el('p', { className: 'muted' });
    const allRead = h.button('✓ تعليم الكل مقروءاً', 'btn-ghost btn-sm', (e) => h.busy(e.currentTarget, async () => (await h.api('/api/alerts/read', { id: 'all' }), await load())));
    const unreadPane = el('div', { className: 'stack' });
    const allPane = el('div', { className: 'stack' });
    root.replaceChildren(
      el('div', { className: 'row', children: [summary, allRead] }),
      el('p', { className: 'small muted', text: 'التنبيهات من قواعد الأتمتة (المشاريع، والملفات الحساسة، والمزامنة، والنسخ الاحتياطية، والمهام). تُكتب بقوالب ثابتة بلا ذكاء، ولا يُنفَّذ إجراء إلا بضغطتك. ومستوى كل قاعدة في «⚙️ الإعدادات ← 🔌 الربط والوكلاء ← ⚡ قواعد الأتمتة».' }),
      ...h.panelTabs('alerts', [
        { id: 'unread', label: '🔔 غير المقروء', children: [unreadPane] },
        { id: 'all', label: '📜 الكل', children: [allPane] },
      ])
    );
    function render() {
      const d = st.data;
      summary.textContent = d.unread ? '🔔 ' + d.unread + ' غير مقروء' + (d.important ? '، منها ' + d.important + ' مهم' : '') + '.' : '✨ لا جديد.';
      allRead.disabled = !d.unread;
      const unread = d.alerts.filter((a) => a.status === 'unread');
      unreadPane.replaceChildren(...(unread.length ? unread.map((a) => alertItem(a, h, load)) : [el('div', { className: 'empty-state', text: '✨ لا تنبيهات جديدة.' })]));
      allPane.replaceChildren(...(d.alerts.length ? d.alerts.map((a) => alertItem(a, h, load)) : [el('div', { className: 'empty-state', text: 'لا تنبيهات بعد.' })]));
    }
    async function load() {
      st.data = await h.api('/api/alerts/state');
      render();
      if (h.onChange) h.onChange(st.data);
      return st.data;
    }
    function clear() {
      st.data = null;
      unreadPane.replaceChildren();
      allPane.replaceChildren();
      summary.textContent = '';
    }
    return { load: load, clear: clear };
  }

  /** بطاقة «⚡ قواعد الأتمتة» في الإعدادات */
  async function renderRules(root, h) {
    const el = h.el;
    let r;
    try {
      r = await h.api('/api/automation/rules');
    } catch (e) {
      root.replaceChildren(el('p', { className: 'small muted', text: '🔒 افتح الخزنة بكلمة المرور الرئيسية لضبط القواعد.' }));
      return;
    }
    const rows = r.rules.map((rule) => {
      const sel = el('select', { attrs: { 'aria-label': 'مستوى قاعدة ' + rule.titleAr } });
      rule.levels.forEach((l) => sel.appendChild(el('option', { text: l.labelAr, attrs: { value: l.id } })));
      sel.value = rule.level;
      sel.addEventListener('change', () =>
        h.busy(sel, async () => {
          const x = await h.api('/api/automation/rules', { ruleId: rule.id, level: sel.value });
          h.toast(x.messageAr, 'ok');
        })
      );
      return el('div', {
        className: 'rule-row',
        children: [
          el('div', { className: 'grow', children: [el('strong', { text: (rule.important ? '❗ ' : '') + rule.titleAr }), el('div', { className: 'small muted', text: '← ' + rule.actionAr + (rule.noteAr ? ' (' + rule.noteAr + ')' : '') })] }),
          sel,
        ],
      });
    });
    root.replaceChildren(
      el('h3', { text: '⚡ قواعد الأتمتة' }),
      el('p', { className: 'small muted', text: 'لكل حدث قاعدة، ولكل قاعدة مستوى: 👁️ مراقبة (يُسجَّل بلا شارة)، أو 💡 اقتراح (تنبيه بشارة)، أو ✅ تنفيذ بموافقة (ومعه زر إجراء لا يعمل إلا بضغطتك). لا ذكاء تلقائياً: النص بقوالب ثابتة. والضبط يتزامن بين أجهزتك.' }),
      ...rows,
      el('p', { className: 'small muted', text: '🔒 ' + r.lockedAr })
    );
  }

  window.SBAlertsView = { create: create, alertItem: alertItem, renderRules: renderRules };
})();
