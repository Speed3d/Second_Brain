/* ============================================================================
 * الملف: src/features/dashboard-app/public/reports-view.js
 * Hint بالعربي: «📊 التقارير» (4.7.0، docs/12 القسم 4.2)، للقائد وحده، بقواعد docs/18:
 *   - create: صفحة التقارير: «📅 اليوم» و«🗓️ هذا الأسبوع» و«📆 هذا الشهر» الآن، وقائمة المحفوظة، وعرض التقرير
 *     من أقسامه (أرقام بمصادرها، وبنود، وما لا بيانات عنه)، و«📋 نسخ النص» و«🗑️».
 *   - 4.7.1: «✨ صغه بالذكاء» (بحارس الأرقام، ثم القالب إن فشل مرتين) و«↩️ القالب الثابت»، واختيار المزوّد لكل جهاز.
 *     والنص المصاغ يُعرض بمحوّل Markdown بسيط بلا innerHTML.
 *   - renderSchedule: بطاقة «📊 جدولة التقارير» في الإعدادات (يومي 8 صباحاً عن أمس، وأسبوعي، وشهري، ونسخة Obsidian).
 *   كل نص عبر textContent. لا ذكاء: الأرقام يحسبها الخادم من بياناتك.
 *   h: { el, api, button, toast, busy, formatDate }
 * ============================================================================ */
'use strict';

(function () {
  const KIND_ICON = { daily: '📅', weekly: '🗓️', monthly: '📆' };

  /** Markdown بسيط إلى عناصر (عناوين، ونقاط، وفاصل، وحواشٍ مائلة) — نص فقط بلا HTML */
  function markdownView(text, el) {
    const out = [];
    let list = null;
    const clean = (t) => t.replace(/\*\*/g, '').replace(/^_(.*)_$/, '$1');
    text.split(/\r?\n/).forEach((line) => {
      const t = line.trim();
      if (/^[-*•]\s+/.test(t)) {
        if (!list) out.push((list = el('ul', { className: 'plain-list' })));
        list.appendChild(el('li', { text: clean(t.replace(/^[-*•]\s+/, '')) }));
        return;
      }
      list = null;
      if (!t) return;
      if (/^---+$/.test(t)) out.push(el('hr'));
      else if (/^###?\s/.test(t)) out.push(el('h4', { text: clean(t.replace(/^#+\s*/, '')) }));
      else if (/^#\s/.test(t)) out.push(el('h3', { text: clean(t.replace(/^#+\s*/, '')) }));
      else if (/^>\s?/.test(t)) out.push(el('p', { className: 'small muted', text: clean(t.replace(/^>\s?/, '')) }));
      else if (/^_.*_$/.test(t)) out.push(el('p', { className: 'small muted', text: clean(t) }));
      else out.push(el('p', { text: clean(t) }));
    });
    return out;
  }

  function create(root, h) {
    const el = h.el;
    const st = { data: null, current: null };
    // 4.7.1: مزوّد «✨ صغه بالذكاء» لهذا الجهاز
    const aiSelect = el('select', { attrs: { 'aria-label': 'مزوّد صياغة التقارير' } });
    aiSelect.addEventListener('change', () => h.busy(aiSelect, async () => h.toast((await h.api('/api/reports/ai-provider', { choice: aiSelect.value })).messageAr, 'ok')));
    const listBox = el('div', { className: 'list compact report-list' });
    const viewer = el('div', { className: 'stack report-viewer' });
    const gen = (kind, label) =>
      h.button(KIND_ICON[kind] + ' ' + label, 'btn-primary btn-sm', (e) =>
        h.busy(e.currentTarget, async () => {
          const r = await h.api('/api/reports/generate', { kind: kind });
          h.toast(r.messageAr, 'ok');
          await load(r.report.id);
        })
      );
    root.replaceChildren(
      el('div', { className: 'card', children: [el('div', { className: 'card-actions', children: [gen('daily', 'تقرير اليوم'), gen('weekly', 'تقرير هذا الأسبوع'), gen('monthly', 'تقرير هذا الشهر')] }), el('div', { className: 'inbox-ai-row small', children: [el('span', { text: '✨ مزوّد «صغه بالذكاء»: ' }), aiSelect] }), el('p', { className: 'small muted', text: 'كل رقم يحسبه البرنامج من بياناتك الفعلية (المهام، والإنجازات، والمعرفة، والمشاريع، والتنبيهات، والمزامنة، والنسخ)، ولكل رقم مصدره، وما لا بيانات عنه يُكتب صراحة. بلا ذكاء. والجدولة في «⚙️ الإعدادات ← 👤 عام ← 📊 جدولة التقارير».' })] }),
      el('div', { className: 'report-layout', children: [el('div', { className: 'card', children: [el('h3', { text: '🗂️ المحفوظة' }), listBox] }), viewer] })
    );

    function renderList() {
      const rs = st.data.reports;
      listBox.replaceChildren(
        ...(rs.length
          ? rs.map((r) =>
              el('button', {
                className: 'report-link' + (st.current && st.current.id === r.id ? ' is-active' : ''),
                attrs: { type: 'button' },
                children: [el('span', { text: (KIND_ICON[r.kind] || '📊') + ' ' + r.labelAr.replace(/^التقرير \S+ — /, '') }), el('span', { className: 'small muted', text: ' · ' + r.kind.replace('daily', 'يومي').replace('weekly', 'أسبوعي').replace('monthly', 'شهري') })],
              })
            )
          : [el('p', { className: 'small muted', text: 'لا تقارير بعد. اضغط أحد الأزرار أعلاه.' })])
      );
      Array.from(listBox.querySelectorAll('.report-link')).forEach((b, i) => b.addEventListener('click', () => open(rs[i].id)));
    }

    function renderReport(r) {
      const sections = r.sections.map((s) =>
        el('section', {
          className: 'card report-section',
          children: [
            el('h3', { text: s.titleAr }),
            s.figures.length
              ? el('div', {
                  className: 'report-figures',
                  children: s.figures.map((f) => el('div', { className: 'report-figure', attrs: { title: 'المصدر: ' + f.sourceAr }, children: [el('strong', { text: String(f.value) }), el('span', { className: 'small', text: f.labelAr }), el('span', { className: 'small muted', text: f.sourceAr })] })),
                })
              : null,
            s.lines.length ? el('ul', { className: 'plain-list small', children: s.lines.map((l) => el('li', { text: l })) }) : null,
            ...s.missingAr.map((m) => el('p', { className: 'small muted', text: 'ℹ️ ' + m })),
          ].filter(Boolean),
        })
      );
      const copy = h.button('📋 نسخ النص', 'btn-ghost btn-sm', async () => {
        try {
          await navigator.clipboard.writeText(r.textAr);
          h.toast('📋 نُسخ نص التقرير.', 'ok');
        } catch (e) {
          h.toast('❌ تعذر النسخ: ' + e.message, 'error');
        }
      });
      const aiBtn = r.writtenBy === 'ai'
        ? h.button('↩️ القالب الثابت', 'btn-ghost btn-sm', (e) => h.busy(e.currentTarget, async () => (h.toast((await h.api('/api/reports/revert', { id: r.id })).messageAr, 'ok'), await open(r.id))))
        : h.button('✨ صغه بالذكاء', 'btn-ghost btn-sm', () =>
            h.busy(aiBtn, async () => {
              aiBtn.textContent = '⏳ يصوغ…';
              try {
                const x = await h.api('/api/reports/ai-write', { id: r.id });
                h.toast(x.messageAr, x.usedAi ? 'ok' : 'error', 9000);
                await open(r.id);
              } finally {
                aiBtn.textContent = '✨ صغه بالذكاء';
              }
            })
          );
      aiBtn.title = r.writtenBy === 'ai' ? 'العودة إلى النص المحسوب من البيانات بلا ذكاء' : 'نص أسلس بالذكاء، وحارس يرفض أي رقم ليس في بياناتك';
      const del = h.button('🗑️', 'btn-ghost btn-sm', (e) => {
        if (!window.confirm('حذف «' + r.labelAr + '»؟ يمكنك توليده ثانية في أي وقت.')) return;
        h.busy(e.currentTarget, async () => {
          h.toast((await h.api('/api/reports/delete', { id: r.id })).messageAr, 'ok');
          st.current = null;
          await load();
        });
      }, { title: 'حذف' });
      viewer.replaceChildren(
        el('div', { className: 'row', children: [el('h2', { text: '📊 ' + r.labelAr }), el('div', { className: 'card-actions', children: [aiBtn, copy, del] })] }),
        el('p', { className: 'small muted', text: 'من ' + r.from + ' إلى ' + r.to + ' · أُنشئ ' + h.formatDate(r.generatedAt) + (r.deviceName ? ' على «' + r.deviceName + '»' : '') + ' · ' + (r.writtenBy === 'ai' ? '✨ صاغه الذكاء (الأرقام متحقق منها)' : 'قالب ثابت بلا ذكاء') }),
        r.writtenBy === 'ai' ? el('section', { className: 'card report-ai-text', children: [el('h3', { text: '✨ النص المصاغ' })].concat(markdownView(r.textAr, el)) }) : null,
        ...sections
      );
    }

    async function open(id) {
      const d = await h.api('/api/reports/view?id=' + encodeURIComponent(id));
      st.current = d.report;
      renderReport(d.report);
      renderList();
    }

    async function load(openId) {
      st.data = await h.api('/api/reports/state');
      if (st.data.ai) {
        aiSelect.replaceChildren(...st.data.ai.providers.map((p) => el('option', { text: p.labelAr + (p.configured ? '' : ' (غير مهيّأ)'), attrs: { value: p.id } })));
        aiSelect.value = st.data.ai.choice;
      }
      renderList();
      const target = openId || (st.current && st.data.reports.some((r) => r.id === st.current.id) ? st.current.id : st.data.reports[0] && st.data.reports[0].id);
      if (target) await open(target);
      else viewer.replaceChildren(el('div', { className: 'empty-state', text: '📊 اختر تقريراً، أو ولّد واحداً الآن.' }));
      return st.data;
    }

    function clear() {
      st.data = null;
      st.current = null;
      listBox.replaceChildren();
      viewer.replaceChildren();
    }

    return { load: load, clear: clear };
  }

  /** بطاقة «📊 جدولة التقارير» في الإعدادات */
  async function renderSchedule(root, h) {
    const el = h.el;
    let d;
    try {
      d = await h.api('/api/reports/state');
    } catch (e) {
      root.replaceChildren(el('p', { className: 'small muted', text: '🔒 افتح الخزنة بكلمة المرور الرئيسية لضبط التقارير.' }));
      return;
    }
    const p = d.prefs;
    const box = (label, checked, onChange) => {
      const i = el('input', { attrs: Object.assign({ type: 'checkbox' }, checked ? { checked: 'checked' } : {}) });
      i.addEventListener('change', () => h.busy(i, async () => h.toast((await onChange(i.checked)).messageAr, 'ok')));
      return el('label', { className: 'check', children: [i, el('span', { text: ' ' + label })] });
    };
    const save = (patch) => h.api('/api/reports/prefs', patch);
    root.replaceChildren(
      el('h3', { text: '📊 جدولة التقارير' }),
      el('p', { className: 'small muted', text: 'التقرير عند الطلب دائماً من صفحة «📊 التقارير». والجدولة اختيارية: يُولَّد تلقائياً بعد الثامنة صباحاً ويصلك تنبيه «جاهز». بلا ذكاء. والضبط يتزامن بين أجهزتك.' }),
      box('📅 يومي: تقرير أمس، كل صباح', p.schedule.daily, (v) => save({ schedule: { daily: v } })),
      box('🗓️ أسبوعي: الأسبوع الماضي، كل أحد', p.schedule.weekly, (v) => save({ schedule: { weekly: v } })),
      box('📆 شهري: الشهر الماضي، يوم 1', p.schedule.monthly, (v) => save({ schedule: { monthly: v } })),
      box('📝 نسخة نصية في Obsidian (05-Reports) — ⚠️ ملفات Obsidian غير مشفّرة', p.obsidian, (v) => save({ obsidian: v }))
    );
  }

  window.SBReportsView = { create: create, renderSchedule: renderSchedule };
})();
