/* ============================================================================
 * الملف: src/features/dashboard-app/public/inbox-view.js
 * Hint بالعربي: صفحة «📥 صندوق الوارد» (4.5.0، docs/12 القسم 3.5)، للقائد وحده، بقواعد docs/18:
 *   - خانة إلقاء سريع في أعلاها (والإلقاء الأسرع من زر 📥 في الشريط العلوي، Alt+I).
 *   - تبويبات: 📥 الجديد (لكل عنصر اقتراح التصنيف بسببه، والنوع والعنوان والمشروع والموعد قابلة للتعديل،
 *     و«✅ اعتمد» و«✏️ تعديل» و«🗃️ تجاهل»)، و ✅ المعتمد (وإلى أين ذهب)، و 🗃️ المتجاهَل (واسترجاع).
 *   لا يُنشأ شيء خارج الوارد إلا بـ «✅ اعتمد». كل نص عبر textContent، والروابط http/https وحدها.
 *   يُنشأ من app.js: window.SBInboxView.create(root, { el, api, button, toast, busy, formatDate, panelTabs, onChange, openTarget }).
 * ============================================================================ */
'use strict';

(function () {
  function create(root, h) {
    const el = h.el;
    const st = { data: null };

    function selectOf(options, value) {
      const s = el('select');
      options.forEach((o) => s.appendChild(el('option', { text: o.label, attrs: { value: o.value } })));
      s.value = value === undefined || value === null ? '' : String(value);
      return s;
    }
    function labeled(text, field, cls) {
      return el('label', { className: cls || '', children: [el('span', { text: text }), field] });
    }
    function linkOf(url) {
      // الرابط مُتحقق منه في الخادم (http/https)، ويُفتح في نافذة منفصلة بلا صلة بالصفحة
      const a = el('a', { className: 'inbox-link', text: '🔗 ' + url, attrs: { href: url, target: '_blank', rel: 'noopener noreferrer' } });
      return a;
    }

    // ===================== الإلقاء =====================
    const capText = el('textarea', { attrs: { rows: '2', maxlength: '5000', placeholder: '📥 ألقِ فكرة أو رابطاً… (Enter للحفظ، Shift+Enter لسطر جديد)', 'aria-label': 'فكرة أو رابط' } });
    const capBtn = el('button', { className: 'btn btn-primary', text: '📥 إلى الوارد', attrs: { type: 'submit' } });
    const capForm = el('form', { className: 'inbox-capture', children: [capText, capBtn] });
    capForm.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!capText.value.trim()) return capText.focus();
      h.busy(capBtn, async () => {
        const r = await h.api('/api/inbox/capture', { text: capText.value });
        h.toast(r.messageAr, 'ok');
        capText.value = '';
        await load();
        capText.focus();
      });
    });
    capText.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        capForm.requestSubmit();
      }
    });

    const summary = el('p', { className: 'muted' });
    const newPane = el('div', { className: 'stack' });
    const filedPane = el('div', { className: 'stack' });
    const dismissedPane = el('div', { className: 'stack' });
    root.replaceChildren(
      el('div', { className: 'card', children: [capForm, el('p', { className: 'small muted', text: 'كل ما يخطر لك يُلقى هنا بسرعة، والبرنامج يقترح مكانه. لا يُنشأ شيء إلا حين تضغط «✅ اعتمد». ومن أي صفحة: زر 📥 في الأعلى أو Alt+I.' })] }),
      summary,
      ...h.panelTabs('inbox', [
        { id: 'new', label: '📥 الجديد', children: [newPane] },
        { id: 'filed', label: '✅ المعتمد', children: [filedPane] },
        { id: 'dismissed', label: '🗃️ المتجاهَل', children: [dismissedPane] },
      ])
    );

    // ===================== عنصر جديد =====================
    function newCard(it) {
      const sg = it.suggestion;
      const type = selectOf(st.data.types.map((t) => ({ value: t.id, label: t.labelAr })), sg.type);
      const title = el('input', { attrs: { type: 'text', maxlength: '300', 'aria-label': 'العنوان' } });
      title.value = sg.title;
      const project = selectOf([{ value: '', label: '— بلا مشروع —' }].concat(st.data.projects.map((p) => ({ value: p.id, label: p.name }))), sg.projectId || '');
      const due = el('input', { attrs: { type: 'date', 'aria-label': 'الموعد' } });
      due.value = sg.due || '';
      const dueRow = labeled('الموعد', due);
      const syncType = () => (dueRow.hidden = type.value !== 'task');
      type.addEventListener('change', syncType);
      syncType();
      const fileBtn = h.button('✅ اعتمد', 'btn-primary btn-sm', (e) =>
        h.busy(e.currentTarget, async () => {
          const r = await h.api('/api/inbox/file', { id: it.id, type: type.value, title: title.value, projectId: project.value || null, due: type.value === 'task' ? due.value || null : null });
          h.toast(r.messageAr, 'ok');
          await load();
        })
      );
      const body = el('div', { className: 'inbox-text pre-wrap', text: it.text || '' });
      const editBtn = h.button('✏️ تعديل', 'btn-ghost btn-sm', () => {
        const ta = el('textarea', { attrs: { rows: '3', maxlength: '5000', 'aria-label': 'نص الفكرة' } });
        ta.value = it.text;
        const save = h.button('💾 حفظ وأعد التصنيف', 'btn-primary btn-sm', (e) =>
          h.busy(e.currentTarget, async () => {
            await h.api('/api/inbox/update', { id: it.id, text: ta.value });
            await load();
          })
        );
        body.replaceWith(el('div', { className: 'stack', children: [ta, el('div', { className: 'card-actions', children: [save, h.button('إلغاء', 'btn-ghost btn-sm', () => load())] })] }));
        ta.focus();
      });
      return el('div', {
        className: 'list-item inbox-item',
        children: [
          el('div', { className: 'row', children: [el('strong', { text: it.typeAr }), el('span', { className: 'small muted', text: h.formatDate(it.createdAt) })] }),
          body,
          it.url ? linkOf(it.url) : null,
          el('p', { className: 'small muted', text: '💡 الاقتراح: ' + it.typeAr + ' — ' + sg.reasonAr }),
          el('div', { className: 'inbox-file', children: [labeled('النوع', type), labeled('العنوان', title, 'grow'), labeled('المشروع', project), dueRow] }),
          el('div', {
            className: 'card-actions',
            children: [
              fileBtn,
              editBtn,
              h.button('🗃️ تجاهل', 'btn-ghost btn-sm', (e) => h.busy(e.currentTarget, async () => (h.toast((await h.api('/api/inbox/dismiss', { id: it.id })).messageAr, 'ok'), await load()))),
            ],
          }),
        ].filter(Boolean),
      });
    }

    function oldCard(it, kind) {
      const where = it.filedAs ? (it.filedAs.type === 'task' ? '✅ المهام' : '🧠 المعرفة') : '';
      const actions = [];
      if (kind === 'filed' && it.filedAs && h.openTarget) actions.push(h.button('↗️ افتح في ' + where, 'btn-ghost btn-sm', () => h.openTarget(it.filedAs)));
      if (kind === 'dismissed') actions.push(h.button('↩️ استرجع', 'btn-ghost btn-sm', (e) => h.busy(e.currentTarget, async () => (h.toast((await h.api('/api/inbox/restore', { id: it.id })).messageAr, 'ok'), await load()))));
      actions.push(
        h.button('🗑️', 'btn-ghost btn-sm', (e) => {
          if (!window.confirm('حذف هذا العنصر من الوارد؟' + (kind === 'filed' ? ' ما صار مهمة أو معرفة يبقى.' : ''))) return;
          h.busy(e.currentTarget, async () => (h.toast((await h.api('/api/inbox/delete', { id: it.id })).messageAr, 'ok'), await load()));
        }, { title: 'حذف' })
      );
      return el('div', {
        className: 'list-item inbox-item' + (kind === 'dismissed' ? ' is-done' : ''),
        children: [
          el('div', { className: 'row', children: [el('strong', { text: (kind === 'filed' ? it.typeAr + ': ' : '') + (it.suggestion.title || it.text.slice(0, 80)) }), el('span', { className: 'small muted', text: h.formatDate(it.filedAt || it.updatedAt) + (where ? ' · ' + where : '') })] }),
          it.text && it.text !== it.suggestion.title ? el('p', { className: 'small muted pre-wrap', text: it.text.slice(0, 400) }) : null,
          it.url ? linkOf(it.url) : null,
          el('div', { className: 'card-actions', children: actions }),
        ].filter(Boolean),
      });
    }

    function render() {
      const d = st.data;
      summary.textContent = d.counts.new ? '📥 ' + d.counts.new + ' في الوارد تنتظر مكانها.' : '✨ الوارد فارغ.';
      newPane.replaceChildren(...(d.items.length ? d.items.map(newCard) : [el('div', { className: 'empty-state', text: '✨ لا جديد. ألقِ فكرة من الخانة أعلاه أو من زر 📥.' })]));
      filedPane.replaceChildren(...(d.filed.length ? d.filed.map((x) => oldCard(x, 'filed')) : [el('div', { className: 'empty-state', text: 'لم يُعتمد شيء بعد.' })]));
      dismissedPane.replaceChildren(...(d.dismissed.length ? d.dismissed.map((x) => oldCard(x, 'dismissed')) : [el('div', { className: 'empty-state', text: 'لا متجاهَل.' })]));
    }

    async function load() {
      st.data = await h.api('/api/inbox/state');
      render();
      if (h.onChange) h.onChange(st.data.counts.new);
      return st.data;
    }

    function clear() {
      st.data = null;
      [newPane, filedPane, dismissedPane].forEach((n) => n.replaceChildren());
      summary.textContent = '';
    }

    return { load: load, clear: clear, focus: () => capText.focus() };
  }

  window.SBInboxView = { create: create };
})();
