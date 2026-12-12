/* ============================================================================
 * الملف: src/features/dashboard-app/public/devices-view.js
 * Hint بالعربي: «🖥️ الأجهزة» (5.0.0، docs/11 الموضوع 5 و docs/12 القسم 5.3)، للقائد وحده، بقواعد docs/18:
 *   - في الأعلى: بطاقة لكل جهاز، ملوّنة حين يعمل ورمادية حين يكون مطفأً، مع آخر ظهور والإصدار وأهم المقاييس.
 *   - تحتها: جدول «المشاريع × الأجهزة» (✓ موجود، ✗ غير موجود، ؟ لا نعرف)، ومخطط تقريبي يربط كل مشروع بأجهزته.
 *   - الضغط على جهاز يفتح صفحته: المعالج والذاكرة والتخزين والكرت، و Second Brain، و Ollama ونماذجه، والصوت، ومشاريعه.
 *   - «📏 قِس الآن» يقيس هذا الجهاز فوراً بدل انتظار الدقيقتين.
 *   - 5.1.0: «✅ اعتمد هذا الجهاز» (بكلمة المرور الرئيسية)، وشارة «🔏 معتمد» على كل بطاقة، وفي صفحة جهاز آخر
 *     أوامر موقّعة («📏 قِس الآن» و«🔄 زامن الآن») و«🚫 ألغِ اعتماده»، وسجل آخر أوامره.
 *   كل نص عبر textContent، والمخطط بـ createElementNS، فلا innerHTML.
 *   h: { el, api, button, toast, busy, formatDate, askPassword }
 * ============================================================================ */
'use strict';

(function () {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const PLATFORM_AR = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' };
  const VOICE_AR = { xtts: 'XTTS-v2', piper: 'Piper', windows: 'صوت Windows', macos: 'صوت macOS' };

  function gib(bytes) {
    return typeof bytes === 'number' && bytes > 0 ? (bytes / 1024 ** 3).toFixed(1) + ' غيغابايت' : '—';
  }
  function pct(v) {
    return typeof v === 'number' ? v + '%' : 'غير متاحة';
  }
  function deg(v) {
    return typeof v === 'number' ? v + '°م' : 'غير متاحة';
  }

  function create(root, h) {
    const el = h.el;
    const st = { data: null, openId: null };
    const note = el('p', { className: 'small muted' });
    const enrollBox = el('div', { className: 'card', attrs: { hidden: '' } });
    const cards = el('div', { className: 'device-grid' });
    const detail = el('div', { className: 'stack' });
    const matrixCard = el('div', { className: 'card' });
    const measure = h.button('📏 قِس الآن', 'btn-ghost btn-sm', (e) =>
      h.busy(e.currentTarget, async () => {
        const r = await h.api('/api/devices/measure', {});
        h.toast(r.messageAr, 'ok');
        render(r);
      })
    );
    root.replaceChildren(
      el('div', { className: 'row', children: [el('p', { className: 'small muted', text: 'كل جهاز ينشر حالته المشفّرة على Drive كل دقيقتين. «يعمل» = ظهر خلال آخر 6 دقائق.' }), measure] }),
      note,
      enrollBox,
      cards,
      detail,
      matrixCard
    );

    /** طلب يحتاج كلمة المرور الرئيسية: إن انتهت صلاحيتها تُطلب، ثم يضغط القائد الزر ثانية */
    async function withPassword(btn, path, body) {
      btn.disabled = true;
      try {
        const r = await h.api(path, body);
        h.toast(r.messageAr, 'ok', 9000);
        render(r);
      } catch (err) {
        if (err.data && err.data.needsSettingsAuth) {
          h.toast('🔐 أدخل كلمة المرور الرئيسية، ثم اضغط الزر مرة أخرى.', 'ok', 9000);
          h.askPassword();
        } else h.toast('❌ ' + err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    }

    function trustBadge(d) {
      if (d.trusted) return el('span', { className: 'badge ok', text: '🔏 معتمد', attrs: { title: 'بصمة المفتاح ' + (d.keyFingerprint || '') } });
      return el('span', { className: 'badge warn', text: d.revokedAt ? '🚫 أُلغي اعتماده' : 'غير معتمد' });
    }

    function statusBadge(d) {
      if (d.isThisDevice) return el('span', { className: 'badge ok', text: '📍 هذا الجهاز' });
      return d.online ? el('span', { className: 'badge ok', text: '🟢 يعمل' }) : el('span', { className: 'badge', text: '⚪ مطفأ' });
    }

    function summaryLine(d) {
      if (d.detail === 'locked') return '🔒 حالته مشفّرة ولا مفتاح هنا لفكّها: افتح الخزنة بكلمة المرور الرئيسية.';
      if (d.detail === 'legacy') return '⚠️ إصدار قديم (قبل 5.0.0): حدّثه لتظهر مقاييسه.';
      const m = d.metrics;
      if (!m) return 'لم يُقَس بعد.';
      const parts = ['المعالج ' + pct(m.cpu && m.cpu.usagePct), 'الذاكرة ' + pct(m.memory && m.memory.usedPct)];
      if (m.gpus && m.gpus[0]) parts.push('الكرت ' + deg(m.gpus[0].temperatureC));
      return parts.join(' · ');
    }

    function card(d) {
      const c = el('button', {
        className: 'card device-card' + (d.online ? '' : ' is-offline') + (st.openId === d.deviceId ? ' is-open' : ''),
        attrs: { type: 'button', 'aria-expanded': st.openId === d.deviceId ? 'true' : 'false' },
        children: [
          el('div', { className: 'row', children: [el('strong', { text: d.deviceName }), statusBadge(d)] }),
          el('div', { children: [trustBadge(d)] }),
          el('p', { className: 'small muted', text: [PLATFORM_AR[d.platform] || d.platform || '', d.appVersion ? 'الإصدار ' + d.appVersion : ''].filter(Boolean).join(' · ') || '—' }),
          el('p', { className: 'small', text: summaryLine(d) }),
          el('p', { className: 'small muted', text: d.isThisDevice ? 'يعمل الآن' : 'آخر ظهور ' + (d.lastSeenAt ? h.formatDate(d.lastSeenAt) : '—') }),
        ],
      });
      c.addEventListener('click', () => {
        st.openId = st.openId === d.deviceId ? null : d.deviceId;
        render(st.data);
      });
      return c;
    }

    function kv(pairs) {
      return el('dl', { className: 'kv', children: pairs.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })]) });
    }

    function devicePage(d) {
      const m = d.metrics;
      const box = el('div', { className: 'card device-page', attrs: { 'aria-label': 'صفحة الجهاز ' + d.deviceName } });
      box.appendChild(el('div', { className: 'row', children: [el('h2', { text: '🖥️ ' + d.deviceName }), statusBadge(d)] }));
      if (d.detail !== 'full' || !m) {
        box.appendChild(el('p', { className: 'muted', text: summaryLine(d) }));
      } else {
        box.appendChild(el('h3', { text: 'الجهاز' }));
        box.appendChild(
          kv([
            ['المعالج', (m.cpu.model || '—') + ' · ' + m.cpu.cores + ' نواة'],
            ['انشغال المعالج', pct(m.cpu.usagePct)],
            ['حرارة المعالج', deg(m.cpu.temperatureC)],
            ['الذاكرة', pct(m.memory.usedPct) + ' من ' + gib(m.memory.totalBytes)],
            ['التخزين', m.disk ? pct(m.disk.usedPct) + ' مستعمل، والمتاح ' + gib(m.disk.freeBytes) + ' من ' + gib(m.disk.totalBytes) : 'غير متاح'],
            ['آخر قياس', h.formatDate(m.measuredAt)],
          ])
        );
        box.appendChild(el('h3', { text: 'كرت الشاشة' }));
        if (!m.gpus || !m.gpus.length) box.appendChild(el('p', { className: 'small muted', text: 'لا كرت NVIDIA (أو لا يوجد nvidia-smi على هذا الجهاز).' }));
        (m.gpus || []).forEach((g) =>
          box.appendChild(
            kv([
              ['الكرت', g.name],
              ['الحرارة', deg(g.temperatureC)],
              ['القدرة', (typeof g.powerDrawW === 'number' ? g.powerDrawW + ' واط' : '—') + (typeof g.powerLimitW === 'number' ? ' من حد ' + g.powerLimitW + ' واط' : '')],
              ['ذاكرة الكرت', typeof g.memoryUsedMiB === 'number' && typeof g.memoryTotalMiB === 'number' ? g.memoryUsedMiB + ' / ' + g.memoryTotalMiB + ' ميغابايت' : '—'],
              ['الانشغال', pct(g.utilizationPct)],
            ])
          )
        );
        box.appendChild(el('h3', { text: 'الذكاء والصوت' }));
        box.appendChild(
          kv([
            ['Ollama', !m.ollama ? 'غير مضبوط' : m.ollama.reachable ? '✅ يعمل · ' + m.ollama.models.length + ' نموذجاً' : '❌ لا يستجيب'],
            ['النماذج', m.ollama && m.ollama.models.length ? m.ollama.models.join('، ') : '—'],
            ['الصوت', m.voice && m.voice.engine ? (VOICE_AR[m.voice.engine] || m.voice.engine) + (m.voice.xttsState ? ' (' + m.voice.xttsState + ')' : '') : 'غير متاح'],
          ])
        );
      }
      box.appendChild(el('h3', { text: 'Second Brain' }));
      box.appendChild(
        kv([
          ['الإصدار', (d.appVersion || '—') + (d.restartRequired ? ' (⚠️ يحتاج إعادة تشغيل: يعمل ' + d.runningVersion + ')' : '')],
          ['الخزنة', d.vaultUnlocked === undefined ? '—' : d.vaultUnlocked ? '🔓 مفتوحة' : '🔒 مقفلة'],
          ['آخر دمج', d.lastMergeAt ? h.formatDate(d.lastMergeAt) : '—'],
          ['آخر نشر', d.lastPublishAt ? h.formatDate(d.lastPublishAt) : '—'],
          ['تعارضات مفتوحة', typeof d.openConflicts === 'number' ? String(d.openConflicts) : '—'],
        ])
      );
      box.appendChild(el('h3', { text: '🔏 الاعتماد والأوامر' }));
      box.appendChild(
        kv([
          ['الحالة', d.trusted ? '🔏 معتمد' : d.revokedAt ? '🚫 أُلغي اعتماده ' + h.formatDate(d.revokedAt) : 'غير معتمد: يُعتمد من عليه هو («✅ اعتمد هذا الجهاز»)'],
          ['بصمة المفتاح', d.keyFingerprint || '—'],
        ])
      );
      if (!d.isThisDevice && d.trusted) {
        const actions = el('div', { className: 'row' });
        if (st.data && st.data.thisDeviceCanSign) {
          [['measure', '📏 قِس الآن'], ['sync', '🔄 زامن الآن']].forEach(([type, label]) =>
            actions.appendChild(
              h.button(label + ' (عن بُعد)', 'btn-ghost btn-sm', (e) =>
                h.busy(e.currentTarget, async () => h.toast((await h.api('/api/devices/command', { to: d.deviceId, type: type })).messageAr, 'ok', 9000))
              )
            )
          );
        } else actions.appendChild(el('span', { className: 'small muted', text: 'اعتمد هذا الجهاز أولاً لترسل منه أوامر موقّعة.' }));
        actions.appendChild(
          h.button('🚫 ألغِ اعتماده', 'btn-ghost btn-sm', (e) => {
            if (!window.confirm('إلغاء اعتماد «' + d.deviceName + '»؟ لن تُقبل أوامره ولا قناة جسره بعد الآن، ولإعادته يُعتمد من عليه من جديد.')) return;
            withPassword(e.currentTarget, '/api/devices/revoke', { trustId: d.trustId });
          })
        );
        box.appendChild(actions);
      }
      const log = d.commandLog || [];
      if (log.length) {
        box.appendChild(el('p', { className: 'small muted', text: 'آخر الأوامر التي وصلته:' }));
        box.appendChild(
          el('ul', {
            className: 'plain-list',
            children: log.slice(0, 5).map((c) => el('li', { text: h.formatDate(c.at) + ' · من «' + (c.fromName || c.from) + '» · ' + c.messageAr })),
          })
        );
      }
      box.appendChild(el('h3', { text: 'مشاريعه' }));
      const projects = d.projects || [];
      box.appendChild(
        projects.length
          ? el('ul', { className: 'plain-list', children: projects.map((p) => el('li', { text: (p.present ? '✓ ' : '✗ ') + p.name + (p.present ? '' : ' (مجلده غير موجود هنا)') + (p.lastCodeChangeAt ? ' · آخر تغيير كود ' + h.formatDate(p.lastCodeChangeAt) : '') })) })
          : el('p', { className: 'small muted', text: d.detail === 'full' ? 'لا مشاريع مُراقَبة.' : 'لا نعرف.' })
      );
      return box;
    }

    function matrix(data) {
      const devices = data.devices;
      if (!data.projects.length) return [el('h2', { text: '📡 المشاريع × الأجهزة' }), el('p', { className: 'muted', text: 'لا مشاريع بعد.' })];
      const head = el('tr', { children: [el('th', { text: 'المشروع', attrs: { scope: 'col' } }), ...devices.map((d) => el('th', { text: d.deviceName, attrs: { scope: 'col' } }))] });
      const rows = data.projects.map((p) =>
        el('tr', {
          children: [
            el('th', { text: p.name, attrs: { scope: 'row' } }),
            ...devices.map((d) => {
              const v = p.onDevices[d.deviceId];
              return el('td', { text: v === true ? '✓' : v === false ? '✗' : '؟', attrs: { 'aria-label': v === true ? 'موجود' : v === false ? 'غير موجود' : 'لا نعرف' } });
            }),
          ],
        })
      );
      const table = el('table', { className: 'device-matrix', children: [el('thead', { children: [head] }), el('tbody', { children: rows })] });
      return [el('h2', { text: '📡 المشاريع × الأجهزة' }), el('div', { className: 'table-scroll', children: [table] }), linkMap(data)];
    }

    /** مخطط تقريبي: المشاريع يميناً والأجهزة يساراً، وخط لكل مشروع موجود على جهاز */
    function linkMap(data) {
      const rowH = 34;
      const n = Math.max(data.projects.length, data.devices.length);
      const height = n * rowH + 16;
      const svg = document.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('viewBox', '0 0 600 ' + height);
      svg.setAttribute('class', 'device-map');
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', 'مخطط يربط كل مشروع بالأجهزة التي يوجد عليها');
      const y = (i, count) => 8 + rowH / 2 + i * rowH + ((n - count) * rowH) / 2;
      const node = (x, yy, label, anchor, offline) => {
        const t = document.createElementNS(SVG_NS, 'text');
        t.setAttribute('x', String(x));
        t.setAttribute('y', String(yy + 4));
        t.setAttribute('text-anchor', anchor);
        t.setAttribute('class', offline ? 'map-label is-offline' : 'map-label');
        t.textContent = label.length > 26 ? label.slice(0, 25) + '…' : label;
        return t;
      };
      data.projects.forEach((p, i) => {
        data.devices.forEach((d, j) => {
          if (p.onDevices[d.deviceId] !== true) return;
          const line = document.createElementNS(SVG_NS, 'line');
          line.setAttribute('x1', '410');
          line.setAttribute('y1', String(y(i, data.projects.length)));
          line.setAttribute('x2', '190');
          line.setAttribute('y2', String(y(j, data.devices.length)));
          line.setAttribute('class', d.online ? 'map-link' : 'map-link is-offline');
          svg.appendChild(line);
        });
      });
      data.projects.forEach((p, i) => svg.appendChild(node(420, y(i, data.projects.length), p.name, 'start', false)));
      data.devices.forEach((d, j) => svg.appendChild(node(180, y(j, data.devices.length), d.deviceName, 'end', !d.online)));
      return svg;
    }

    function render(data) {
      st.data = data;
      note.textContent = data.problemAr || '';
      note.hidden = !data.problemAr;
      const self = data.devices.find((d) => d.isThisDevice);
      const needEnroll = data.syncReady && !data.thisDeviceCanSign;
      enrollBox.hidden = !needEnroll;
      if (needEnroll) {
        const enroll = h.button('✅ اعتمد هذا الجهاز', 'btn-primary btn-sm', (e) => withPassword(e.currentTarget, '/api/devices/enroll', {}));
        enrollBox.replaceChildren(
          el('h2', { text: '🔏 هذا الجهاز غير معتمد بعد' }),
          el('p', {
            className: 'small',
            text:
              (self && self.revokedAt ? 'أُلغي اعتماده سابقاً. ' : '') +
              'الاعتماد يولّد لهذا الجهاز مفتاحاً خاصاً في مخزن مفاتيح النظام، ويضيفه إلى أجهزتك الموثوقة بكلمة المرور الرئيسية. فيرسل أوامر موقّعة ويستقبلها، وتصل جولات الوكلاء منه وإليه والخزنة مقفلة.',
          }),
          enroll
        );
      }
      cards.replaceChildren(...data.devices.map(card));
      const open = data.devices.find((d) => d.deviceId === st.openId);
      detail.replaceChildren(...(open ? [devicePage(open)] : []));
      matrixCard.replaceChildren(...matrix(data));
    }

    return {
      load: async () => render(await h.api('/api/devices')),
      clear: () => {
        st.data = null;
        st.openId = null;
        cards.replaceChildren();
        detail.replaceChildren();
        matrixCard.replaceChildren();
      },
    };
  }

  window.SBDevicesView = { create: create };
})();
