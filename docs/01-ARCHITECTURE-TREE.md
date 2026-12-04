# 🌳 الهيكلية الشجرية المتفرعة للمشروع (Strict Modular Architecture Tree)

> **تطبيقاً للقانونين (2) و (3):** هذه الوثيقة تحدد الشجرة الفعلية للمشروع في `D:\Second Brain` وتمنع خلط الملفات أو الأقسام.
> **آخر مراجعة:** `2026-11-23` (الإصدار 4.1.1) — مطابقة للملفات المتتبعة في Git. الشرح التفصيلي لكل جزء في [`00-INDEX-AND-FULL-DETAILS.md`](00-INDEX-AND-FULL-DETAILS.md).
> 🔒 = ملف/مجلد شخصي **لا يُرفع إلى GitHub** (انظر `.gitignore`).

---

## 1. شجرة المجلدات

```text
📁 D:\Second Brain\
│
├── 📄 README.md                                # البدء السريع: التشغيل، الاختبار، الربط، والأمان
├── 📄 00-Master-Implementation-Plan.md         # الرؤية والخطة الهندسية الشاملة (القانون 1)
├── 📄 CONSTITUTION-AND-RULES.md                # الدستور والقوانين التسعة الملزمة
├── 📄 CHANGELOG.md                             # سجل الإصدارات: ما الجديد في كل إصدار (القانون 9)
├── 📄 CLAUDE.md                                # يُقرأ تلقائياً في كل جلسة Claude Code: القواعد، ويشير إلى docs/17
├── 📄 Launch-Second-Brain.bat                  # مشغّل يدوي بديل (يعمل من أي قرص، ويفتح المتصفح بعد جاهزية الخادم)
├── 📄 .gitignore                               # ما لا يُرفع أبداً (البيانات، الإعدادات الحقيقية، المحتوى الشخصي، vendor)
├── 📄 .gitattributes                           # نهايات الأسطر: LF لسكربتات الماك، CRLF لسكربتات Windows
│
├── 📁 docs\                                    # التوثيق الهندسي الحي
│   ├── 📄 00-INDEX-AND-FULL-DETAILS.md         # الفهرس والتفاصيل الدقيقة: الشرح الكامل للبرنامج
│   ├── 📄 01-ARCHITECTURE-TREE.md              # هذه الوثيقة
│   ├── 📄 02-EXECUTION-ROADMAP.md              # خارطة الطريق وحالة كل مرحلة (القانون 4)
│   ├── 📄 03-PROGRESS-AND-ISSUES-LOG.md        # ما أُنجز، المشاكل، الحلول، والمتبقي (القانون 5)
│   ├── 📄 04-CODE-AND-FUNCTIONS-INDEX.md       # فهرس الدوال الحي (يُولَّد آلياً — القانون 7)
│   ├── 📄 05-TESTS-ARCHIVE-REPORT.md           # تقرير الاختبارات الدائم (يُولَّد آلياً — القانون 8)
│   ├── 📄 06-FIXES-AND-IMPROVEMENTS-PLAN.md    # خطة الإصلاحات المعتمدة وحالة كل بند
│   ├── 📄 07-EXPANSION-PLAN.md                 # خطة التوسعة (الأجهزة، التثبيت، المزامنة) وحالة كل مرحلة
│   ├── 📄 08-AI-CONNECTION-GUIDE.md            # دليل ربط الذكاء (الاشتراكات، Ollama) والصوت العربي
│   ├── 📄 09-MAC-SETUP-HANDOFF.md              # تسليم جلسة الماك: النقل، المتطلبات، الخطوات، سجل التنفيذ
│   ├── 📄 10-WINDOWS-RETURN-HANDOFF.md         # العودة إلى Windows بعد الماك: ما تغيّر، الخطوات، الدروس
│   ├── 📄 11-IDEAS-DISCUSSION-DECISIONS.md     # قرارات نقاش الأفكار الجديدة
│   ├── 📄 12-EXECUTION-PLAN.md                 # خطة التنفيذ التفصيلية المعتمدة وحالة كل مرحلة
│   ├── 📄 13-ISSUES-AND-SOLUTIONS-REFERENCE.md # مرجع الأعطال والحلول
│   ├── 📄 14-MAC-SYNC-2.0-HANDOFF.md          # تسليم الماك: ترحيل المزامنة 2.0 والتشخيص
│   ├── 📄 15-PASSKEYS-MEASUREMENT-HANDOFF.md  # تسليم قياس Passkeys و PRF على الجهازين (مكتمل)
│   ├── 📄 16-PHASE-2-VERIFICATION-CHECKLIST.md # قائمة التحقق الشاملة للمرحلة 2 على الجهازين، وجدول النتائج
│   ├── 📄 17-NEW-SESSION-HANDOFF.md           # ابدأ من هنا في أي محادثة جديدة: الحالة، وطريقة العمل، وما تبقّى بالضبط
│   ├── 📄 18-UI-ARCHITECTURE.md               # هيكل الواجهة ودستورها (4.2.3): الجرد، والقواعد الثمانية، والخريطة
│   └── 📁 archive\                             # وثائق ونماذج تاريخية لم تعد مستخدمة
│
├── 📁 Obsidian-Vault\                          # العقل المعرفي (يُفتح ببرنامج Obsidian)
│   ├── 📁 .obsidian\                           # الإعدادات + الثيم snippets/second-brain-hud.css
│   ├── 📁 00-Command-Center\                   # لوحة القيادة، خريطة Canvas، ونسخة فهرس الدوال
│   ├── 📁 01-Commander-Profile\                # AI-Coding-Standards.md (مرفوع) + About-Commander.md 🔒
│   ├── 📁 02-Projects\ 🔒                      # ستة ملفات لكل مشروع + AI-Conversations (تُحدَّث آلياً)
│   ├── 📁 03-AI-Shared-Memory\                 # Memory-Index.md (مرفوع) + Memory-Stream.md 🔒 + *-Sessions\ 🔒
│   ├── 📁 04-Family-Emergency-Guide\ 🔒        # دليل العائلة، جدول المشاريع والفواتير، والتشغيل على جهاز جديد
│   └── 📁 05-Knowledge\ 🔒                     # (4.0.3) معرفة المشاريع المختارة غير الحساسة، مولّدة آلياً بروابط [[...]]
│
└── 📁 Second-Brain-System\                     # النظام البرمجي (Node.js 24 + TypeScript، بلا أي حزم خارجية)
    ├── 📄 package.json                         # أوامر: start / test / scan:code / mcp
    ├── 📄 tsconfig.json
    ├── 📁 config\
    │   ├── 📄 branding.json 🔒                 # الهوية فقط
    │   ├── 📄 settings.json 🔒                 # الذكاء، الموصلات، المراقب، الأمان، المشاريع (والمسارات المخصصة إن وُجدت)
    │   ├── 📄 branding.example.json            # نموذج مرفوع
    │   └── 📄 settings.example.json            # نموذج مرفوع
    ├── 📁 data\ 🔒                             # الخزنة، النسخ الاحتياطية، الذاكرة، حالة السحب والفحص، السجلات
    │
    ├── 📁 install\                         # المرحلة ب: التشغيل التلقائي والنافذة المستقلة
    │   ├── 📄 second-brain.ico              # أيقونة الاختصارات
    │   ├── 📄 device-identity.ts            # هوية الجهاز (مشتركة بين المثبّتَين): إنشاء، إبقاء، أو استبدال المنقولة
    │   ├── 📁 windows\                      # install/uninstall-windows.ps1، run-server.ps1 (إعادة تشغيل عند التعطل)، open-app (نافذة --app)
    │   └── 📁 macos\                        # install/uninstall-macos.sh (LaunchAgent)، open-app.sh
    ├── 📁 src\
    │   ├── 📁 core\                            # [CORE] لا يعتمد إلا على shared
    │   │   ├── 📄 config-manager.ts            # الإعدادات: الفصل، الترحيل، التحقق، المسارات النسبية
    │   │   ├── 📄 crypto-engine.ts             # AES-256-GCM + scrypt (N=2^17)، تغليف المفاتيح، مفتاح الطوارئ بخانة تحقق
    │   │   ├── 📄 folder-permissions.ts        # (ISS-046) فحص صلاحيات مجلد البرنامج: هل يكتب فيه حساب آخر على الجهاز؟
    │   │   ├── 📄 runtime-version.ts           # (ISS-032) هل الكود العامل هو كود القرص؟ وإلا «يحتاج إعادة تشغيل»
    │   │   └── 📄 logger.ts                    # سجل التشغيل
    │   │
    │   ├── 📁 features\                        # [FEATURES] كل ميزة في مجلدها
    │   │   ├── 📁 vault\
    │   │   │   ├── 📄 vault-manager.ts         # الخزنة v3: مفتاح بيانات بكلمة المرور، والخزنة العائلية بمفتاح مستقل، والترقية من v2، وحفظ ذرّي
    │   │   │   └── 📄 family-vault.ts          # اقتراحات «ما تحتاجه العائلة»، وحالة الخزنة العائلية، وأماكن النسخ القديمة
    │   │   ├── 📁 project-indexer\
    │   │   │   ├── 📄 project-scanner.ts       # تشريح المشروع + التأمين الفعلي للملفات الحساسة
    │   │   │   ├── 📄 secret-file-hunter.ts    # صيد الملفات الحساسة (.env، keystore، مفاتيح...)
    │   │   │   ├── 📄 git-inspector.ts         # الفرع، آخر commit، والملفات الحساسة المرفوعة على Git
    │   │   │   ├── 📄 obsidian-sync.ts         # الوثائق الست مع حماية الملاحظات اليدوية وسجل تغييرات عند التغيّر فقط
    │   │   │   ├── 📄 project-details.ts       # تفاصيل صفحة المشروع: التقرير، السجل، الذاكرة، المحادثات، سياق الخلاصة
    │   │   │   ├── 📄 project-launcher.ts      # فتح مجلد المشروع أو VS Code (بلا shell، للمشاريع المسجّلة فقط)
    │   │   │   └── 📄 project-watcher.ts       # المراقب الدوري وإعادة الفحص الشاملة
    │   │   ├── 📁 ai-memory\
    │   │   │   ├── 📄 shared-memory-service.ts # الذاكرة المشتركة (مع حذف الأسرار)
    │   │   │   ├── 📄 mcp-controls.ts         # مفاتيح أدوات MCP لكل جهاز، وسجل عملياتها بلا محتوى (mcp-audit.log)
    │   │   │   ├── 📄 transcript-harvester.ts  # السحب التزايدي وربط الجلسات بالمشاريع
    │   │   │   └── 📁 connectors\              # claude-code-connector.ts، antigravity-connector.ts، connector-types.ts
    │   │   ├── 📁 assistant\
    │   │   │   ├── 📄 assistant-engine.ts      # بناء السياق (بلا محتوى الخزنة) ووضعا القائد والعائلة + خلاصة المشروع
    │   │   │   ├── 📄 untrusted-content.ts     # الحماية من التعليمات المدسوسة: وسم البيانات غير الموثوقة والتنقية
    │   │   │   ├── 📄 provider-tester.ts       # زر اختبار الاتصال لكل مزوّد مع سبب الفشل والحل المقترح
    │   │   │   └── 📁 providers\               # claude-cli (Claude عبر الاشتراك) / claude / gemini / ollama / local + provider-registry (التراجع) + stream-parsers
    │   │   ├── 📁 auth\
    │   │   │   ├── 📄 passkey-probe.ts         # قياس دعم Passkeys و PRF: تصنيف الجهاز وتقارير بلا أسرار (تمهيد المرحلة 2.2)
    │   │   │   ├── 📄 webauthn.ts              # التحقق بلا حزم: CBOR، و authenticatorData، ومفتاح COSE (ES256 و RS256)، والتوقيع، والأصل
    │   │   │   ├── 📄 passkey-store.ts         # الدخول بالـ Passkey: غلاف DEK بسرّ PRF محلي على الجهاز، والتسجيل والفتح والإبطال
    │   │   │   └── 📄 two-factor.ts            # المصادقة الثنائية: الحالة داخل الخزنة، والتفعيل والتحقق، والرموز الاحتياطية المجزّأة
    │   │   ├── 📁 family-emergency\
    │   │   │   ├── 📄 emergency-kit-service.ts # كتيب الطوارئ (في الذاكرة فقط)
    │   │   │   ├── 📄 backup-service.ts        # النسخ بالصيغة 3 (حمولة كاملة وحمولة عائلية) والاستعادة إلى مجلد جديد
    │   │   │   ├── 📄 old-copies.ts            # حصر وحذف النسخ القديمة التي يفتحها مفتاح الطوارئ القديم
    │   │   │   └── 📄 family-portal.ts         # بوابة العائلة: جهات الاتصال والتعليمات والفواتير، وسجل خطوات الطوارئ بالمفتاح العائلي
    │   │   ├── 📁 knowledge\                  # المرحلة 3: المعرفة المترابطة (4.0.0 – 4.1.0)
    │   │   │   ├── 📄 knowledge-types.ts       # 12 نوع عقدة، و 6 علاقات مسمّاة، والحالة والثقة والمصدر، والتحقق
    │   │   │   ├── 📄 knowledge-store.ts       # مفتاح المعرفة KK (HKDF من مفتاح البيانات)، وملفات مشفّرة في data/knowledge/
    │   │   │   ├── 📄 knowledge-migration.ts   # الترحيل الحتمي من الذاكرة المشتركة
    │   │   │   ├── 📄 knowledge-query.ts       # البحث، والجيران، والمسار، وسجل القرارات، والخط الزمني، وسياق المساعد
    │   │   │   ├── 📄 knowledge-access.ts      # نسخة KK المحلية لـ MCP، واعتماد اقتراحات المراجعة أو رفضها
    │   │   │   ├── 📄 extraction-service.ts    # الاستخراج بالذكاء من المحادثات (بزر)، وكشف التعارض، والمهمة في الخلفية
    │   │   │   ├── 📄 obsidian-export.ts       # التصدير إلى Obsidian/05-Knowledge لكل مشروع مختار، بلا الحساس
    │   │   │   └── 📄 knowledge-view.ts        # ما تعرضه الواجهة: المخطط، وتفاصيل العقدة، والخط الزمني، وسجل القرارات
    │   │   ├── 📁 tasks\                      # المرحلة 3.4: المهام والأهداف (4.4.0)، واللوحة والتطور الشخصي (4.4.1)
    │   │   │   ├── 📄 task-types.ts            # الأنواع والتحقق، والتواريخ، والتكرار (الموعد التالي بعد اليوم)
    │   │   │   ├── 📄 task-store.ts            # مفتاح المهام TK (HKDF من KK)، وملفات مشفّرة في data/tasks/
    │   │   │   └── 📄 task-service.ts          # الحفظ والإنجاز إلى سجل الإنجازات، والأهداف وتقدّمها، والقوائم، واللوحة والنقل، والتطور والتمرّن
    │   │   ├── 📁 agent-bridge\               # المرحلة 3.3: جسر الوكلاء (4.2.0)
    │   │   │   ├── 📄 bridge-types.ts          # الوكلاء، والخيوط بمستوياتها ونمط اعتمادها، والضوابط، والجولات، والتحقق
    │   │   │   ├── 📄 bridge-store.ts          # مفتاح الجسر BK (HKDF من KK)، وملفات مشفّرة في data/agent-bridge/
    │   │   │   └── 📄 bridge-service.ts        # الهوية من --agent، ودورة الحياة، والنمطان (أ) و (ب)، والاعتماد للقائد وحده
    │   │   ├── 📁 conversations\
    │   │   │   └── 📄 conversation-store.ts    # حفظ المحادثات مشفّرة (العائلية بالمفتاح العائلي)، الفتح والحذف، ونقلها بعد الترقية
    │   │   ├── 📁 sync\                       # المزامنة بين الأجهزة (2.0: الكتابة من كل الأجهزة)
    │   │   │   ├── 📄 hlc.ts                   # العدّاد الذكي: ترتيب التغييرات بلا اعتماد على ساعة الجهاز
    │   │   │   ├── 📄 records.ts               # تفكيك البيانات إلى سجلات، وتطبيقها كمعاملة واحدة
    │   │   │   ├── 📄 sync-store.ts            # الفهرس المحلي، الظل، التعارضات، السلة (data/sync/)
    │   │   │   ├── 📄 multi-writer-sync.ts     # النشر، الدمج، التعارضات، الضغط، الإقلاع، الترحيل من 1.9، قفل الأجهزة القديمة
    │   │   │   ├── 📄 code-ownership.ts        # من يكتب الوثائق المولّدة: صاحب آخر تغيير في الكود
    │   │   │   ├── 📄 sync-context.ts          # هوية الجهاز، سياق المزامنة، قفل 1.9 (للأجهزة القديمة)، الحارس
    │   │   │   ├── 📄 snapshot-sync.ts         # صيغة 1.9: النسخ المشفرة واستيرادها (يعتمد عليها الترحيل)
    │   │   │   └── 📄 sync-service.ts          # الدورة عند فتح الخزنة وكل دقيقتين، زامن الآن، التعارضات، السلة
    │   │   ├── 📁 voice\
    │   │   │   ├── 📄 tts-service.ts           # النطق العربي المحلي: XTTS ثم Piper ثم Windows ثم macOS
    │   │   │   ├── 📄 xtts-engine.ts           # عامل XTTS-v2 الدائم (تحميل مرة واحدة، إطفاء بعد 30 دقيقة)
    │   │   │   └── 📄 xtts-worker.py           # عامل Python: يحمّل النموذج ويولّد WAV لكل جملة
    │   │   ├── 📁 maintenance\
    │   │   │   └── 📄 reset-service.ts         # وضع التطوير: التصفير إلى السلة، الاسترجاع، إفراغ السلة
    │   │   └── 📁 dashboard-app\
    │   │       ├── 📄 desktop-server.ts        # الموجّه على 127.0.0.1 + طبقات الحماية + تشغيل المراقب
    │   │       ├── 📄 http-utils.ts            # الرد، حد الطلب، الكوكيز، Host/CSRF، رؤوس الأمان
    │   │       ├── 📄 session-manager.ts       # جلسة الخزنة، القفل التلقائي، تأخير المحاولات
    │   │       ├── 📁 routes\                  # state، vault، project، memory، assistant، emergency، portal (بوابة العائلة)، auth (قياس Passkeys والدخول بها)، mcp (أدوات MCP وسجلها)، maintenance، conversation، voice، sync، knowledge (المعرفة، للقائد وحده)، و bridge (جسر الوكلاء، للقائد وحده)، و task (المهام والأهداف، للقائد وحده)، و second-factor-gate (بوابة المصادقة الثنائية)
    │   │       └── 📁 public\                  # index.html، styles.css، app.js، hologram.js، graph-view.js (مخطط المعرفة بالقوى، بلا مكتبة)، agent-bridge-view.js (لوحة جسر الوكلاء)، tasks-view.js (قسم المهام: القائمة، واللوحة، والأهداف، والتطور، والإنجازات)، icon.svg (CSP صارمة: الملفات المسموحة في STATIC_ASSETS)
    │   │
    │   ├── 📁 shared\                          # [SHARED] لا يعتمد على أي طبقة أخرى
    │   │   ├── 📄 types.ts
    │   │   ├── 📄 file-helpers.ts              # الكتابة الذرّية، أسماء الملفات الآمنة
    │   │   ├── 📄 html-helpers.ts              # escapeHtml
    │   │   ├── 📄 secret-redaction.ts          # حذف الأسرار من النصوص (29 نمطاً: JSON، والمقسوم على سطرين، و .env، و Cloudflare…)
    │   │   ├── 📄 arabic-count.ts              # العدد مع المعدود بصيغة عربية سليمة (countAr)
    │   │   ├── 📄 totp.ts                      # HOTP و TOTP (RFC 4226 و 6238)، و Base32، ورابط otpauth
    │   │   └── 📄 qr-code.ts                   # مولّد باركود QR يدوي (Byte، M، الإصدارات 1–10) ورسم SVG: الكتيب، والمصادقة الثنائية، وإضافة جهاز
    │   │
    │   └── 📁 tools\                           # [TOOLS] أدوات مستقلة
    │       ├── 📄 mcp-memory-server.ts         # خادم MCP (8 أدوات، منها البحث في المعرفة وسجل القرارات) لـ Claude Code و Antigravity
    │       ├── 📄 code-registry-scanner.ts     # مولّد فهرس الدوال
    │       ├── 📄 install-arabic-voice.ts      # تنزيل Piper والصوت Kareem (Windows) أو التحقق من Majed (الماك)
    │       ├── 📄 install-xtts-voice.ts        # تثبيت XTTS-v2 في vendor (بعد قبول الرخصة)
    │       └── 📄 restore-drill.ts             # تمرين الاستعادة: استعادة نسخة في مجلد معزول والتحقق من 6 نقاط
    │
    └── 📁 tests\                               # [TESTS] دائمة ومعزولة عن البيانات الحقيقية
        ├── 📄 run-all-tests.ts                 # المشغّل + توليد docs/04 و docs/05
        ├── 📄 test-environment.ts              # البيئة المؤقتة المعزولة وبيانات الاختبار
        ├── 📄 01-core-and-vault.test.ts
        ├── 📄 02-project-indexer.test.ts
        ├── 📄 03-ai-shared-memory.test.ts
        ├── 📄 04-family-emergency.test.ts
        ├── 📄 05-tools-and-dashboard.test.ts
        ├── 📄 06-security.test.ts
        ├── 📄 07-integration.test.ts
        ├── 📄 08-disaster-recovery.test.ts     # محاكاة دليل الجهاز الجديد من البداية للنهاية
        ├── 📄 09-project-page.test.ts          # صفحة المشروع
        ├── 📄 10-maintenance.test.ts           # التصفير والاسترجاع والاعتماد النهائي
        ├── 📄 11-connection-guide.test.ts      # اختبار الاتصال بالمزوّدين
        ├── 📄 12-claude-subscription.test.ts   # Claude عبر الاشتراك بمحاكي Claude Code وهمي
        ├── 📄 13-conversations-and-voice.test.ts # المحادثات المشفّرة والنطق العربي المحلي
        ├── 📄 14-installer.test.ts             # المثبّت، هوية الجهاز، الأيقونة، نظام الإصدارات
        ├── 📄 15-sync.test.ts                  # صيغة 1.9 والترحيل إلى 2.0 وقفل الأجهزة القديمة
        ├── 📄 16-multi-writer-sync.test.ts     # المزامنة متعددة الكتابة بمحاكاة 3 أجهزة (15 سيناريو)
        ├── 📄 17-runtime-safety.test.ts        # حمايات التشغيل: الكود القديم في الذاكرة (ISS-032)، والحذف الجماعي (ISS-028)، وشرط الظهور (ISS-033)
        ├── 📄 18-family-vault.test.ts          # الخزنة العائلية v3: الترقية، والعلامة، والمحادثات، والمزامنة بين جهازين، والنسخ القديمة، والمسارات
        ├── 📄 19-family-portal.test.ts         # بوابة العائلة: المحتوى، والسجل بالمفتاح العائلي، والمزامنة، والنسخ وتمرين الاستعادة، والمساعد، والمسارات
        ├── 📄 20-passkey-probe.test.ts         # قياس Passkeys: التصنيف، والتقرير بلا أسرار، والمسارات، والمشغّلات على localhost
        ├── 📄 21-passkeys.test.ts              # الدخول بالـ Passkeys: مصادق برمجي حقيقي، والرفض في 11 حالة، والإبطال، والعزل، والمسارات
        ├── 📄 22-qr-code.test.ts               # مولّد QR: متجهات المعيار، والسعة الرسمية، وقارئ عكسي مستقل، والكتيب
        ├── 📄 23-two-factor.test.ts            # المصادقة الثنائية: متجهات RFC، والحالة، والرموز الاحتياطية، وبوابة الفتح بكلمة المرور
        ├── 📄 24-prompt-injection.test.ts      # التعليمات المدسوسة: التنقية، والوسوم في كل الأوضاع، والعزل بلا أدوات
        ├── 📄 25-log-redaction.test.ts         # السجلات: أسرار متعمّدة لا تُكتب، والتدوير، ومخرجات الطرفية ورسائل الأعطال
        ├── 📄 26-mcp-controls.test.ts          # أدوات MCP: المفاتيح، والسجل بلا محتوى، وعملية خادم حقيقية عبر stdio، والمسارات
        ├── 📄 27-redaction-patterns.test.ts    # التنقيح: الأنماط الجديدة، و JSON، والمقسوم على سطرين، وكتل الكود، والحذف الخاطئ، والأعداد
        ├── 📄 28-phase2-security.test.ts       # الجامعة للمرحلة 2: جدول الصلاحيات، وكل مسار محمي، وحدود المفاتيح، ولا نص صريح لأي سرّ
        ├── 📄 29-security-review-leads.test.ts # خيوط المراجعة الأمنية ISS-046 حتى ISS-053
        ├── 📄 30-knowledge-base.test.ts        # أساس المعرفة: المفتاح، والتخزين، والترحيل، والاستعلامات، والمزامنة
        ├── 📄 31-knowledge-mcp-review.test.ts  # المعرفة مع MCP، والنسخة المحلية، وقائمة المراجعة، والمسارات
        ├── 📄 32-knowledge-extraction.test.ts  # الاستخراج بالذكاء وكشف التعارض بمزوّد وهمي
        ├── 📄 33-knowledge-obsidian-export.test.ts # التصدير إلى Obsidian، و .gitignore يستبعد 05-Knowledge
        ├── 📄 34-knowledge-assistant.test.ts   # المساعد يجيب من المعرفة في وضع القائد وحده
        ├── 📄 35-knowledge-ui.test.ts          # واجهة المعرفة: التصفية، ورسم القوى على 1500 عقدة، والمسارات، والصفحة
        ├── 📄 36-agent-bridge.test.ts          # جسر الوكلاء: النمطان، والقواعد، والهوية و MCP، والتشفير والنسخ، والمسارات
        ├── 📄 37-ui-architecture.test.ts       # دستور الواجهة (docs/18): أبواب الإعدادات، والبيت الواحد، ولا نموذج داخل نموذج
        ├── 📄 38-tasks.test.ts                 # المهام والأهداف: التكرار، والإنجازات، والقوائم، والأهداف، والتشفير، والمزامنة، والمسارات
        └── 📄 39-board-and-growth.test.ts      # لوحة Kanban والتطور الشخصي: النقل، والتمرّن، والتوافق، والتشفير، والمزامنة، والمسارات
```

---

## 2. قواعد الفصل بين الطبقات (تُفحص آلياً)

1. **`src/shared/`** لا يستورد من أي طبقة أخرى.
2. **`src/core/`** يستورد من `shared` فقط، ولا يعرف شيئاً عن الميزات.
3. **`src/features/`** كل مجلد مسؤول عن ميزة واحدة، ويستخدم `core` و `shared`. الاستيراد بين الميزات مسموح عند الحاجة الصريحة (مثل استخدام الخزنة في الفاحص).
4. **`src/tools/`** أدوات مستقلة تُشغَّل من سطر الأوامر أو تستدعيها أدوات خارجية (MCP).
5. **`public/`** ملفات واجهة ثابتة: بلا سكربتات أو أنماط مضمّنة، وكل نص يُعرض عبر `textContent`.
6. **`tests/`** تعمل في مجلد مؤقت عبر `SECOND_BRAIN_CONFIG_PATH` ولا تلمس البيانات الحقيقية أبداً.

## 3. أين تُحفظ البيانات الشخصية؟

| البيانات | المكان | يُرفع إلى GitHub؟ |
| :--- | :--- | :--- |
| الأسرار وكلمات المرور ومفاتيح API | `data/encrypted-vault/vault.aes256.json` (مشفرة) | ❌ |
| النسخ الاحتياطية | `data/encrypted-backups/` (+ مجلد إضافي اختياري) | ❌ |
| المشاريع والدخل والفواتير | `config/settings.json` و `Obsidian-Vault/02-Projects/` | ❌ |
| المعرفة المترابطة (العُقد والعلاقات والاقتراحات) | `data/knowledge/` (مشفّرة بمفتاح المعرفة)، ونسخة المفتاح المحلية `data/knowledge/device-key.json` (لا تُزامَن ولا تُنسخ) | ❌ |
| المهام والأهداف وسجل الإنجازات وعُقد التطور | `data/tasks/` (`tasks` و `goals` و `done` و `growth`، مشفّرة بمفتاح مشتق من مفتاح المعرفة، وتُزامَن منذ 4.4.0) | ❌ |
| جسر الوكلاء (الوكلاء والخيوط والضوابط والجولات) | `data/agent-bridge/` (مشفّرة بمفتاح مشتق من مفتاح المعرفة، محلية لا تُزامَن في 4.2.0) | ❌ |
| المعرفة المُصدَّرة إلى Obsidian (بالاختيار) | `Obsidian-Vault/05-Knowledge/` (نص غير مشفّر) | ❌ |
| المحادثات المؤرشفة والذاكرة | `Obsidian-Vault/03-AI-Shared-Memory/*-Sessions/` و `Memory-Stream.md` و `data/ai-memory-store.json` | ❌ |
| دليل العائلة وملف القائد | `Obsidian-Vault/04-Family-Emergency-Guide/` و `About-Commander.md` | ❌ |
| الكود والوثائق والثيم | بقية المشروع | ✅ |
