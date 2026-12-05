/* ============================================================================
 * الملف: src/features/dashboard-app/public/inbox-view.js
 * Hint بالعربي: صفحة «📥 صندوق الوارد» (4.5.0، docs/12 القسم 3.5)، للقائد وحده، بقواعد docs/18:
 *   - خانة إلقاء سريع في أعلاها (والإلقاء الأسرع من زر 📥 في الشريط العلوي، Alt+I).
 *   - تبويبات: 📥 الجديد (لكل عنصر اقتراح التصنيف بسببه، والنوع والعنوان والمشروع والموعد قابلة للتعديل،
 *     و«✅ اعتمد» و«✏️ تعديل» و«🗃️ تجاهل»)، و ✅ المعتمد (وإلى أين ذهب)، و 🗃️ المتجاهَل (واسترجاع).
 *   - 4.5.1: «📎 أرفق ملفاً» والسحب والإفلات (حتى 25MB)، و«🎙️ سجّل» (MediaRecorder، حتى 10 دقائق، يُحفظ «بانتظار
 *     التحويل إلى نص»). والمرفق يُعرض في العنصر: صورة، أو مشغّل صوت، أو «⬇️ تنزيل». والأدوات نفسها في نافذة 📥
 *     (window.SBInboxView.uploadFile و recorderButton و attachDropZone).
 *   - 4.5.2: «✨ صنّف بالذكاء» في كل عنصر جديد، واختيار مزوّده فوق التبويبات (لكل جهاز). النتيجة اقتراح يُراجَع.
 *   لا يُنشأ شيء خارج الوارد إلا بـ «✅ اعتمد». كل نص عبر textContent، والروابط http/https وحدها.
 *   يُنشأ من app.js: window.SBInboxView.create(root, { el, api, button, toast, busy, formatDate, panelTabs, onChange, openTarget }).
 * ============================================================================ */
'use strict';

(function () {
  const MAX_BYTES = 25 * 1024 * 1024;
  const MAX_RECORD_SEC = 600;

  function readAsBase64(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1] || '');
      r.onerror = () => reject(r.error || new Error('تعذرت قراءة الملف.'));
      r.readAsDataURL(blob);
    });
  }

  function sizeAr(n) {
    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + 'MB';
    if (n >= 1024) return Math.round(n / 1024) + 'KB';
    return n + 'B';
  }

  /** رفع ملف أو تسجيل إلى الوارد. h: { api, toast } */
  async function uploadFile(file, h, extra) {
    if (!file || !file.size) throw new Error('الملف فارغ.');
    if (file.size > MAX_BYTES) throw new Error('«' + (file.name || 'الملف') + '» أكبر من 25MB (' + sizeAr(file.size) + ').');
    const dataBase64 = await readAsBase64(file);
    const r = await h.api('/api/inbox/upload', {
      kind: (extra && extra.kind) || 'file',
      name: file.name || '',
      mime: file.type || 'application/octet-stream',
      dataBase64: dataBase64,
      durationSec: extra && extra.durationSec !== undefined ? extra.durationSec : undefined,
    });
    h.toast(r.messageAr, 'ok');
    return r;
  }

  /** رفع ملفات متعددة واحداً واحداً، ثم onDone */
  async function uploadMany(files, h, onDone) {
    for (const f of Array.from(files || [])) {
      try {
        await uploadFile(f, h);
      } catch (e) {
        h.toast('❌ ' + e.message, 'error');
      }
    }
    if (onDone) await onDone();
  }

  /** منطقة إفلات: الملفات تُرفع، والرابط أو النص المسحوب يُكتب في الخانة */
  function attachDropZone(zone, h, textarea, onDone) {
    zone.addEventListener('dragover', (e) => {
      e.preventDefault();
      zone.classList.add('is-over');
    });
    zone.addEventListener('dragleave', (e) => {
      if (!zone.contains(e.relatedTarget)) zone.classList.remove('is-over');
    });
    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      zone.classList.remove('is-over');
      const dt = e.dataTransfer;
      if (dt.files && dt.files.length) return uploadMany(dt.files, h, onDone);
      const text = dt.getData('text/uri-list') || dt.getData('text/plain');
      if (text && textarea) {
        textarea.value = (textarea.value ? textarea.value + '\n' : '') + text.trim();
        textarea.focus();
      }
    });
  }

  /** زر «📎 أرفق ملفاً» بخانة ملفات مخفية */
  function attachButton(h, onDone) {
    const input = h.el('input', { attrs: { type: 'file', multiple: 'multiple', hidden: 'hidden', 'aria-hidden': 'true' } });
    const btn = h.button('📎 أرفق ملفاً', 'btn-ghost btn-sm', () => input.click(), { title: 'حتى 25MB للملف' });
    input.addEventListener('change', async () => {
      const files = input.files;
      await h.busy(btn, () => uploadMany(files, h, onDone));
      input.value = '';
    });
    return h.el('span', { children: [btn, input] });
  }

  /** زر «🎙️ سجّل»: يبدأ ويوقف، ويرفع التسجيل «بانتظار التحويل إلى نص» */
  function recorderButton(h, onDone) {
    const st = { rec: null, stream: null, chunks: [], started: 0, timer: null };
    const btn = h.button('🎙️ سجّل', 'btn-ghost btn-sm', () => (st.rec ? stop() : start()), { 'aria-pressed': 'false' });
    const label = () => {
      const sec = Math.floor((Date.now() - st.started) / 1000);
      btn.textContent = '⏹️ أوقف (' + Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0') + ')';
      if (sec >= MAX_RECORD_SEC) stop();
    };
    async function start() {
      if (!window.MediaRecorder || !navigator.mediaDevices) return h.toast('❌ المتصفح لا يدعم التسجيل الصوتي.', 'error');
      try {
        st.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (e) {
        return h.toast('❌ لم يُسمح باستعمال الميكروفون: ' + (e.message || e.name), 'error');
      }
      const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((t) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t));
      st.rec = type ? new MediaRecorder(st.stream, { mimeType: type }) : new MediaRecorder(st.stream);
      st.chunks = [];
      st.rec.ondataavailable = (e) => e.data && e.data.size && st.chunks.push(e.data);
      st.rec.onstop = async () => {
        const sec = Math.round((Date.now() - st.started) / 1000);
        const mime = (st.rec.mimeType || 'audio/webm').split(';')[0];
        const blob = new Blob(st.chunks, { type: mime });
        st.stream.getTracks().forEach((t) => t.stop());
        st.rec = null;
        clearInterval(st.timer);
        btn.textContent = '🎙️ سجّل';
        btn.setAttribute('aria-pressed', 'false');
        btn.classList.remove('is-recording');
        if (!blob.size) return h.toast('❌ التسجيل فارغ.', 'error');
        try {
          await uploadFile(blob, h, { kind: 'voice', durationSec: sec });
          if (onDone) await onDone();
        } catch (e) {
          h.toast('❌ ' + e.message, 'error');
        }
      };
      st.started = Date.now();
      st.rec.start(1000);
      st.timer = setInterval(label, 500);
      label();
      btn.setAttribute('aria-pressed', 'true');
      btn.classList.add('is-recording');
    }
    function stop() {
      if (st.rec && st.rec.state !== 'inactive') st.rec.stop();
    }
    return btn;
  }

  /** عرض مرفق العنصر: صورة، أو مشغّل صوت، أو تنزيل */
  function attachmentView(it, h) {
    const a = it.attachment;
    if (!a) return null;
    const src = '/api/inbox/attachment?id=' + encodeURIComponent(it.id);
    // الاسم في <bdi>: اسم لاتيني أو بأرقام لا يقلب ترتيب السطر العربي
    const meta = h.el('span', { className: 'small muted', children: [h.el('span', { text: it.kind === 'voice' ? '🎙️ ' : '📎 ' }), h.el('bdi', { text: a.name }), h.el('span', { text: ' · ' + sizeAr(a.size) })] });
    const dl = h.el('a', { className: 'btn btn-ghost btn-sm', text: '⬇️ تنزيل', attrs: { href: src + '&download=1', download: a.name } });
    let preview = null;
    if (/^image\/(png|jpeg|gif|webp)$/.test(a.mime)) preview = h.el('img', { className: 'inbox-thumb', attrs: { src: src, alt: a.name, loading: 'lazy' } });
    else if (/^audio\//.test(a.mime)) preview = h.el('audio', { attrs: { controls: 'controls', preload: 'none', src: src } });
    return h.el('div', { className: 'inbox-attachment', children: [preview, h.el('div', { className: 'row', children: [meta, dl] })].filter(Boolean) });
  }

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
    const tools = el('div', { className: 'card-actions', children: [attachButton(h, () => load()), recorderButton(h, () => load())] });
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
    // 4.5.2: مزوّد «✨ صنّف بالذكاء» (كاختيار مزوّد استخراج المعرفة: ظاهر ويُغيَّر في أي وقت)
    const aiSelect = el('select', { attrs: { 'aria-label': 'مزوّد التصنيف بالذكاء' } });
    aiSelect.addEventListener('change', () =>
      h.busy(aiSelect, async () => {
        const r = await h.api('/api/inbox/ai-provider', { choice: aiSelect.value });
        h.toast(r.messageAr, 'ok');
      })
    );
    const aiRow = el('div', { className: 'inbox-ai-row small', children: [el('span', { text: '✨ مزوّد «صنّف بالذكاء»: ' }), aiSelect] });
    const newPane = el('div', { className: 'stack' });
    const filedPane = el('div', { className: 'stack' });
    const dismissedPane = el('div', { className: 'stack' });
    root.replaceChildren(
      (function () {
        const card = el('div', { className: 'card inbox-drop', children: [capForm, tools, el('p', { className: 'small muted', text: 'كل ما يخطر لك يُلقى هنا بسرعة، والبرنامج يقترح مكانه. لا يُنشأ شيء إلا حين تضغط «✅ اعتمد». اسحب الملفات إلى هنا (حتى 25MB للملف)، أو سجّل فكرتك بصوتك. ومن أي صفحة: زر 📥 في الأعلى أو Alt+I.' })] });
        attachDropZone(card, h, capText, () => load());
        return card;
      })(),
      el('div', { className: 'row', children: [summary, aiRow] }),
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
      const aiBtn = h.button('✨ صنّف بالذكاء', 'btn-ghost btn-sm', () =>
        h.busy(aiBtn, async () => {
          aiBtn.textContent = '⏳ يفكّر…';
          try {
            const r = await h.api('/api/inbox/ai-classify', { id: it.id });
            h.toast(r.messageAr, 'ok');
            await load();
          } finally {
            aiBtn.textContent = '✨ صنّف بالذكاء';
          }
        })
      );
      aiBtn.title = 'يرسل نص هذا العنصر وحده (بلا مرفقاته) إلى المزوّد المختار، ويعود باقتراح تراجعه قبل الاعتماد';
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
          attachmentView(it, h),
          el('p', { className: 'small muted', text: '💡 الاقتراح: ' + it.typeAr + ' — ' + sg.reasonAr }),
          el('div', { className: 'inbox-file', children: [labeled('النوع', type), labeled('العنوان', title, 'grow'), labeled('المشروع', project), dueRow] }),
          el('div', {
            className: 'card-actions',
            children: [
              fileBtn,
              aiBtn,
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
          if (!window.confirm('حذف هذا العنصر من الوارد؟' + (it.attachment ? ' ومرفقه «' + it.attachment.name + '» يُحذف معه.' : '') + (kind === 'filed' ? ' ما صار مهمة أو معرفة يبقى.' : ''))) return;
          h.busy(e.currentTarget, async () => (h.toast((await h.api('/api/inbox/delete', { id: it.id })).messageAr, 'ok'), await load()));
        }, { title: 'حذف' })
      );
      return el('div', {
        className: 'list-item inbox-item' + (kind === 'dismissed' ? ' is-done' : ''),
        children: [
          el('div', { className: 'row', children: [el('strong', { text: (kind === 'filed' ? it.typeAr + ': ' : '') + (it.suggestion.title || it.text.slice(0, 80)) }), el('span', { className: 'small muted', text: h.formatDate(it.filedAt || it.updatedAt) + (where ? ' · ' + where : '') })] }),
          it.text && it.text !== it.suggestion.title ? el('p', { className: 'small muted pre-wrap', text: it.text.slice(0, 400) }) : null,
          it.url ? linkOf(it.url) : null,
          attachmentView(it, h),
          el('div', { className: 'card-actions', children: actions }),
        ].filter(Boolean),
      });
    }

    function render() {
      const d = st.data;
      if (d.ai) {
        aiSelect.replaceChildren(...d.ai.providers.map((p) => el('option', { text: p.labelAr + (p.configured ? '' : ' (غير مهيّأ)'), attrs: { value: p.id } })));
        aiSelect.value = d.ai.choice;
      }
      summary.textContent = (d.counts.new ? '📥 ' + d.counts.new + ' في الوارد تنتظر مكانها.' : '✨ الوارد فارغ.') + (d.attachments && d.attachments.count ? ' 📎 المرفقات: ' + d.attachments.count + ' (' + sizeAr(d.attachments.bytes) + ').' : '') + (d.attachments && d.attachments.warnAr ? ' ' + d.attachments.warnAr : '');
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

  window.SBInboxView = { create: create, uploadFile: uploadFile, uploadMany: uploadMany, recorderButton: recorderButton, attachButton: attachButton, attachDropZone: attachDropZone };
})();
