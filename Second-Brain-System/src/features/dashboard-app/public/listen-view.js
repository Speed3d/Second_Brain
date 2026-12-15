/* ============================================================================
 * الملف: src/features/dashboard-app/public/listen-view.js
 * Hint بالعربي: زر «🎙️ سندوسة» في الشريط العلوي ونافذته (6.0.0، docs/12 القسم 6.2)، للقائد وحده:
 *   - الزر يقول دائماً هل الميكروفون مفتوح، والنافذة فيها التشغيل والإيقاف وآخر طلب سُمع.
 *   - الحالة تصل لحظتها من /api/voice/events. والاتصال ينقطع عند قفل الخزنة، فيُقال «متوقف».
 *   - النص المسموع يُعرض ولا يُنفَّذ: القائد يضعه في المحادثة بنفسه (التنفيذ بالصوت في 6.2).
 *   يُنشأ من app.js: window.SBListenView.create({ el, api, button, busy, onOpen, useText }).
 * ============================================================================ */
'use strict';

(function () {
  const OFF = { available: true, enabled: false, state: 'off', wakeName: 'سندوسة', heard: null, errorAr: '' };
  const LABELS = {
    off: '🔇 سندوسة',
    failed: '⚠️ سندوسة',
    loading: '⏳ سندوسة',
    listening: '🎙️ سندوسة',
    greeting: '👋 نعم؟',
    command: '👂 أسمعك…',
    thinking: '💭 أفكّر…',
    unheard: '🤷 لم أسمع',
  };
  const LINES = {
    off: 'الميكروفون مغلق.',
    failed: 'توقف الاستماع، والميكروفون مغلق.',
    loading: 'يُحمَّل المستمع… بضع ثوانٍ.',
    listening: 'الميكروفون مفتوح، وتنتظر اسمها فقط. لا يُكتب كلامكم ولا يُحفظ.',
    greeting: 'سمعت اسمها، وترد عليك.',
    command: 'قل طلبك الآن.',
    thinking: 'تكتب ما قلته.',
    unheard: 'لم تسمع طلباً. نادِها من جديد.',
  };
  const ON = ['loading', 'listening', 'greeting', 'command', 'thinking', 'unheard'];

  function create(h) {
    const btn = document.getElementById('listenBtn');
    const pop = document.getElementById('listenPopover');
    let status = OFF;
    let source = null;

    function render() {
      const on = ON.indexOf(status.state) >= 0;
      btn.textContent = LABELS[status.state] || LABELS.off;
      btn.className = 'sync-btn' + (status.state === 'failed' ? ' is-warn' : on ? ' is-ok' : '');
      btn.title = on ? 'الميكروفون مفتوح' : 'الميكروفون مغلق';
      if (pop.hidden) return;
      const parts = [
        h.el('div', { className: 'sync-pop-head', children: [h.el('strong', { text: '🎙️ ' + status.wakeName }), h.button('✕', 'btn-ghost btn-sm', () => toggle(false), { 'aria-label': 'إغلاق' })] }),
        h.el('p', { className: 'small', text: LINES[status.state] || LINES.off, attrs: { role: 'status' } }),
      ];
      if (status.errorAr) parts.push(h.el('p', { className: 'small', text: '⚠️ ' + status.errorAr }));
      if (status.heard) {
        parts.push(h.el('p', { className: 'listen-heard', text: '«' + status.heard.text + '»' }));
        parts.push(h.button('💬 ضعها في المحادثة', 'btn-primary btn-sm', () => (toggle(false), h.useText(status.heard.text))));
      }
      if (!status.available) {
        parts.push(h.el('p', { className: 'small muted', text: 'أدوات السماع غير مثبّتة على هذا الجهاز. ثبّتها مرة واحدة بالأمر:' }));
        parts.push(h.el('p', { className: 'mono small', text: 'node src/tools/install-listen-tools.ts', attrs: { dir: 'ltr' } }));
      } else {
        const row = h.el('div', { className: 'card-actions' });
        const flip = h.button(on ? '⏹ أوقف الاستماع' : '▶️ شغّل الاستماع', on ? 'btn-ghost btn-sm' : 'btn-primary btn-sm', () =>
          h.busy(flip, async () => {
            // الحالة الجديدة تصل من الأحداث أيضاً؛ رد الطلب يكفي إن كان الاتصال منقطعاً
            status = await h.api('/api/voice/listen', { enabled: !on });
            render();
          })
        );
        row.appendChild(flip);
        parts.push(row);
        parts.push(h.el('p', { className: 'small muted', text: 'يتوقف وحده حين تُقفل الخزنة، ويعود حين تفتحها إن تركته مشغّلاً.' }));
      }
      pop.replaceChildren(...parts);
    }

    function toggle(open) {
      const show = open === undefined ? pop.hidden : open;
      if (show && !source) return;
      pop.hidden = !show;
      btn.setAttribute('aria-expanded', String(show));
      if (show) h.onOpen();
      render();
    }

    /** للقائد: يتصل بالأحداث. بلا جلسة قائد: يقطعها ويقول «متوقف» */
    function connect(isCommander) {
      if (source && isCommander && source.readyState !== EventSource.CLOSED) return;
      if (source) source.close();
      source = null;
      status = OFF;
      if (isCommander) {
        source = new EventSource('/api/voice/events');
        source.onmessage = (e) => {
          const before = status;
          status = JSON.parse(e.data);
          // النداء يفتح النافذة وحدها: القائد يرى أنها سمعته وماذا كتبت
          if (status.state === 'greeting' || (status.heard && (!before.heard || before.heard.at !== status.heard.at) && before !== OFF)) toggle(true);
          else render();
        };
        source.onerror = () => {
          status = Object.assign({}, OFF, { errorAr: 'انقطع الاتصال بالبرنامج.' });
          render();
        };
      } else pop.hidden = true;
      render();
    }

    return { connect: connect, toggle: toggle };
  }

  window.SBListenView = { create: create };
})();
