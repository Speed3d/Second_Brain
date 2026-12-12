/* ============================================================================
 * الملف: src/features/dashboard-app/public/room-view.js
 * Hint بالعربي: «غرفة المشروع» (5.4.0، docs/21 القسم 4.1)، للقائد وحده، بقواعد docs/18:
 *   - renderTop: «📌 المشروع» (ملخصه، والتقنيات، والفرع، وآخر إيداع، والتغييرات غير المودَعة) و«🧭 أين وصلنا»
 *     (فارغة حتى أول مهمة: يكتبها مدير العمل في 5.5.0 – 5.7.0).
 *   - renderSide: المحادثات السابقة (مع المساعد في هذه الغرفة، ومحادثات Claude و Antigravity المسحوبة لهذا المشروع)،
 *     وسجل العمل (آخر التغييرات)، وأرشيف الجسر القديم للقراءة.
 *   كل نص عبر textContent.
 *   h: { el, button, formatDate, openConversation(id) }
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
      sideRoot.replaceChildren(
        ...[
        el('h2', { text: '🗂 ما سبق في هذا المشروع' }),
        section('💬 محادثاتك هنا', mine, 'لا محادثات بعد في هذه الغرفة.'),
        section('🤖 جلسات Claude و Antigravity', agents, 'لا جلسات مسحوبة لهذا المشروع بعد.'),
        section('🛠 سجل العمل', work, 'لا تغييرات مسجّلة بعد.'),
        d.archive.length ? section('📦 أرشيف الجسر القديم', archive, '') : null,
        ].filter(Boolean)
      );
    }

    return {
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
