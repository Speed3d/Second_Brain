/**
 * ============================================================================
 * الملف: src/features/workflow/git-ops.ts
 * القسم: Features -> Workflow (عمليات Git المضبوطة لمدير العمل، الإصدار 5.5.0 — docs/21 القرارات 2 و 11)
 * Hint بالعربي: كل ما يكتبه Second Brain في مستودع مشروع يمر من هنا، ولا شيء غيره:
 *               - gitState: هل هو مستودع، والفرع، وعدد التغييرات غير المودَعة، وهل له مستودع بعيد.
 *               - القرار 11: مستودع فيه تغييرات غير مودَعة لا تبدأ فيه مهمة. والقائد يختار: «أودِعها أولاً»
 *                 (إيداع محلي في فرعه الحالي، بلا رفع)، أو «احفظها جانباً» (git stash -u)، أو «إلغاء». ولا شيء دون اختياره.
 *               - فرع المهمة sb/<الاسم> من الفرع الحالي (القرار 2). والفرع الرئيسي لا يُمسّ هنا أبداً.
 *               الأوامر بـ execFile بمعاملات (لا صدفة shell)، داخل مجلد المشروع، وبهوية Git الخاصة بالقائد.
 *               5.7.0: الرفع إلى فرع المهمة وحده (بلا سؤال عن كلمة مرور: GIT_TERMINAL_PROMPT=0)، وجلبه على جهاز آخر
 *               («▶️ أكمل من هنا»)، والدمج في الفرع الرئيسي ورفعه بضغطة القائد وحدها.
 * ============================================================================
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';

/** حالة مستودع المشروع */
export interface GitState {
  isRepo: boolean;
  branch: string;
  dirtyCount: number;
  /** أول الملفات المتغيّرة (للعرض) */
  dirtyFiles: string[];
  hasRemote: boolean;
  /** 5.6.0: الفرع الرئيسي (منه تتفرّع المهام) */
  defaultBranch: string;
  problemAr?: string;
}

function git(cwd: string, args: string[], timeoutMs = 20000): string {
  // 5.7.0: لا سؤال تفاعلي أبداً (كلمة مرور أو محرّر): يفشل الأمر بسبب واضح بدل أن يعلّق
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GCM_INTERACTIVE: 'never' };
  return execFileSync('git', args, { cwd, encoding: 'utf-8', timeout: timeoutMs, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env }).trim();
}

/** أول سطر مفهوم من خطأ git */
function gitError(err: unknown): string {
  const e = err as { stderr?: string; message?: string };
  const text = String(e?.stderr || e?.message || err);
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^hint:/i.test(l))[0]?.slice(0, 300) ?? 'خطأ غير معروف';
}

const TASK_BRANCH = /^sb\/[a-z0-9][a-z0-9-]{0,60}$/;
const ANY_BRANCH = /^[A-Za-z0-9._/-]{1,200}$/;

/**
 * Hint بالعربي: أسماء الملفات من git status --porcelain. لا يُقصّ أول السطر (ISS-074): « M ملف» تبدأ بمسافة
 *               هي جزء من الحالة، وقصّها كان يأكل أول حرف من اسم أول ملف.
 */
function porcelainFiles(cwd: string, extra: string[] = []): string[] {
  const out = execFileSync('git', ['status', '--porcelain', ...extra], { cwd, encoding: 'utf-8', timeout: 20000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  return out
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => l.slice(3).replace(/^"|"$/g, ''));
}

/**
 * Hint بالعربي: دالة حالة المستودع (قراءة فقط). لا ترمي.
 */
export function gitState(projectPath: string): GitState {
  const base: GitState = { isRepo: false, branch: '', dirtyCount: 0, dirtyFiles: [], hasRemote: false, defaultBranch: '' };
  if (!projectPath || !fs.existsSync(projectPath)) return { ...base, problemAr: 'مجلد المشروع غير موجود على هذا الجهاز.' };
  try {
    if (git(projectPath, ['rev-parse', '--is-inside-work-tree']) !== 'true') return { ...base, problemAr: 'المشروع ليس مستودع Git.' };
  } catch {
    return { ...base, problemAr: 'المشروع ليس مستودع Git: لا ينتقل عمله بين الأجهزة حتى يصير مستودعاً.' };
  }
  try {
    const branch = git(projectPath, ['branch', '--show-current']);
    const porcelain = porcelainFiles(projectPath);
    const remotes = git(projectPath, ['remote']).split(/\r?\n/).filter(Boolean);
    return {
      isRepo: true,
      branch,
      dirtyCount: porcelain.length,
      dirtyFiles: porcelain.slice(0, 12),
      hasRemote: remotes.length > 0,
      defaultBranch: defaultBranchOf(projectPath, branch),
      ...(branch ? {} : { problemAr: 'المستودع ليس على فرع (HEAD منفصل): انتقل إلى فرع أولاً.' }),
    };
  } catch (err) {
    return { ...base, isRepo: true, problemAr: `تعذّرت قراءة حالة Git: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}` };
  }
}

/**
 * Hint بالعربي: الفرع الرئيسي (5.6.0، قرار القائد: كل مهمة تتفرّع منه): فرع origin/HEAD، ثم main، ثم master،
 *               وإلا الفرع الحالي إن لم يكن فرع مهمة.
 */
export function defaultBranchOf(projectPath: string, current = ''): string {
  try {
    const ref = git(projectPath, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
    const name = ref.replace(/^origin\//, '');
    if (name && hasBranch(projectPath, name)) return name;
  } catch {
    // لا origin/HEAD
  }
  for (const name of ['main', 'master']) if (hasBranch(projectPath, name)) return name;
  return /^sb\//.test(current) ? '' : current;
}

function hasBranch(projectPath: string, name: string): boolean {
  try {
    git(projectPath, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Hint بالعربي: اسم فرع المهمة من عنوانها: sb/<حروف لاتينية وأرقام>، وإلا sb/task-<جزء من المعرّف>.
 */
export function taskBranchName(title: string, taskId: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const tail = taskId.replace(/^W-/, '').slice(0, 6);
  return `sb/${slug ? `${slug}-` : 'task-'}${tail}`;
}

/** خيار القائد للتغييرات غير المودَعة (القرار 11) */
export type DirtyAction = 'commit' | 'stash';

/**
 * Hint بالعربي: دالة تنفيذ خيار القائد قبل المهمة: إيداع محلي في الفرع الحالي (بلا رفع)، أو حفظ جانباً.
 *               المخرجات: وصف ما حدث بالعربية.
 */
export function resolveDirty(projectPath: string, action: DirtyAction, taskTitle: string): string {
  const before = gitState(projectPath);
  if (!before.isRepo || before.problemAr) throw new Error(before.problemAr ?? 'المستودع غير صالح.');
  if (!before.dirtyCount) return 'لا تغييرات غير مودَعة.';
  const label = `Second Brain: قبل مهمة «${taskTitle.slice(0, 80)}»`;
  if (action === 'commit') {
    git(projectPath, ['add', '-A']);
    git(projectPath, ['commit', '-m', label]);
    return `💾 أُودعت ${before.dirtyCount} تغييراً في الفرع «${before.branch}» (محلياً، بلا رفع).`;
  }
  git(projectPath, ['stash', 'push', '-u', '-m', label]);
  return `📦 حُفظت ${before.dirtyCount} تغييراً جانباً (git stash). تعيدها متى شئت بالأمر git stash pop.`;
}

/**
 * Hint بالعربي: دالة إنشاء فرع المهمة من الفرع الرئيسي (5.6.0) والانتقال إليه. ترفض إن كانت تغييرات غير مودَعة،
 *               أو كان الفرع موجوداً. المخرجات: الفرع الأساس والفرع الجديد.
 */
export function createTaskBranch(projectPath: string, branch: string): { baseBranch: string; branch: string } {
  if (!/^sb\/[a-z0-9][a-z0-9-]{0,60}$/.test(branch)) throw new Error('اسم فرع المهمة غير صالح.');
  const st = gitState(projectPath);
  if (!st.isRepo || st.problemAr) throw new Error(st.problemAr ?? 'المستودع غير صالح.');
  if (st.dirtyCount) throw new Error(`في المشروع ${st.dirtyCount} تغييراً غير مودَع: اختر «أودِعها أولاً» أو «احفظها جانباً» أولاً.`);
  try {
    git(projectPath, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
    throw new Error(`الفرع ${branch} موجود من قبل.`);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('الفرع')) throw err;
  }
  const base = st.defaultBranch || st.branch;
  git(projectPath, ['switch', '-c', branch, base]);
  return { baseBranch: base, branch };
}

// ===================== 5.6.0: مدير العمل =====================

/**
 * Hint بالعربي: الانتقال إلى فرع المهمة قبل التشغيل. يرفض إن كانت تغييرات غير مودَعة على فرع آخر.
 */
export function switchToTaskBranch(projectPath: string, branch: string): void {
  if (!TASK_BRANCH.test(branch)) throw new Error('اسم فرع المهمة غير صالح.');
  const st = gitState(projectPath);
  if (!st.isRepo) throw new Error(st.problemAr ?? 'المشروع ليس مستودع Git.');
  if (st.branch === branch) return;
  if (st.dirtyCount) throw new Error(`في المشروع ${st.dirtyCount} تغييراً غير مودَع على الفرع «${st.branch}».`);
  if (!hasBranch(projectPath, branch)) throw new Error(`فرع المهمة ${branch} غير موجود في المستودع.`);
  git(projectPath, ['switch', branch]);
}

/** الملفات المتغيّرة الآن (غير المودَعة) */
export function changedFiles(projectPath: string): string[] {
  return porcelainFiles(projectPath, ['-uall']).slice(0, 500);
}

/**
 * Hint بالعربي: إيداع محلي لكل التغييرات في فرع المهمة (والرفع بعده بـ pushTaskBranch، 5.7.0). المخرجات: المعرّف والملفات، أو null بلا تغييرات.
 *               لا يودِع إلا وهو على فرع مهمة sb/…: الفرع الرئيسي لا يُمسّ.
 */
export function commitTaskStep(projectPath: string, message: string): { sha: string; files: string[] } | null {
  const st = gitState(projectPath);
  if (!/^sb\//.test(st.branch)) throw new Error('الإيداع في فرع المهمة وحده.');
  const files = changedFiles(projectPath);
  if (!files.length) return null;
  git(projectPath, ['add', '-A']);
  git(projectPath, ['commit', '-q', '-m', message.slice(0, 300)]);
  return { sha: git(projectPath, ['rev-parse', 'HEAD']), files };
}

/**
 * Hint بالعربي: فرق إيداع (لعرض الفرق ولمراجعة المراجع)، مقصوص إلى حد.
 */
export function commitDiff(projectPath: string, sha: string, maxChars = 60000): string {
  if (!/^[a-f0-9]{7,64}$/.test(sha)) throw new Error('معرّف الإيداع غير صالح.');
  const out = git(projectPath, ['show', '--stat', '--patch', '--format=%H%n%s%n', '--no-color', sha], 30000);
  return out.length > maxChars ? `${out.slice(0, maxChars)}\n… (قُصّ الفرق: ${out.length} حرفاً)` : out;
}

/**
 * Hint بالعربي: فرق المهمة كلها (من الفرع الأساس حتى فرع المهمة) للمدقق، مقصوص.
 */
export function branchDiff(projectPath: string, base: string, branch: string, maxChars = 80000): string {
  if (!/^[A-Za-z0-9._/-]{1,200}$/.test(base) || !/^sb\/[a-z0-9][a-z0-9-]{0,60}$/.test(branch)) throw new Error('فرع غير صالح.');
  const out = git(projectPath, ['diff', '--stat', '--patch', '--no-color', `${base}...${branch}`], 30000);
  return out.length > maxChars ? `${out.slice(0, maxChars)}\n… (قُصّ الفرق: ${out.length} حرفاً)` : out;
}

// ===================== 5.7.0: الرفع والجلب والدمج =====================

/** معرّف آخر إيداع في فرع (أو '') */
export function headOf(projectPath: string, ref = 'HEAD'): string {
  try {
    return git(projectPath, ['rev-parse', '--verify', '--quiet', ref]);
  } catch {
    return '';
  }
}

function hasOrigin(projectPath: string): boolean {
  try {
    return git(projectPath, ['remote']).split(/\r?\n/).includes('origin');
  } catch {
    return false;
  }
}

/** نتيجة الرفع: رُفع أم لا، وسبب مفهوم */
export interface PushResult {
  pushed: boolean;
  commit: string;
  noteAr: string;
}

/**
 * Hint بالعربي: رفع فرع المهمة إلى origin (فرع المهمة وحده). لا يرمي: الفشل سبب مفهوم يظهر في «أين وصلنا»،
 *               والعمل يبقى مودَعاً محلياً.
 */
export function pushTaskBranch(projectPath: string, branch: string): PushResult {
  if (!TASK_BRANCH.test(branch)) return { pushed: false, commit: '', noteAr: 'اسم فرع المهمة غير صالح.' };
  const commit = headOf(projectPath, `refs/heads/${branch}`);
  if (!hasOrigin(projectPath)) return { pushed: false, commit, noteAr: 'لا مستودع بعيد (origin) لهذا المشروع: العمل مودَع على هذا الجهاز وحده، فلا يُكمل من جهاز آخر.' };
  try {
    git(projectPath, ['push', '--quiet', '-u', 'origin', `refs/heads/${branch}:refs/heads/${branch}`], 90000);
    return { pushed: true, commit, noteAr: '' };
  } catch (err) {
    return { pushed: false, commit, noteAr: `تعذّر الرفع: ${gitError(err)}. العمل مودَع على هذا الجهاز، ويُرفع في الخطوة التالية.` };
  }
}

/**
 * Hint بالعربي: «▶️ أكمل من هنا»: جلب فرع المهمة من origin، والانتقال إليه على هذا الجهاز (تقديم سريع فقط).
 *               يرفض إن كانت تغييرات غير مودَعة، أو كان الفرع المحلي قد افترق عن المرفوع. المخرجات: آخر إيداع.
 */
export function fetchTaskBranch(projectPath: string, branch: string): string {
  if (!TASK_BRANCH.test(branch)) throw new Error('اسم فرع المهمة غير صالح.');
  const st = gitState(projectPath);
  if (!st.isRepo) throw new Error(st.problemAr ?? 'المشروع ليس مستودع Git.');
  if (st.dirtyCount) throw new Error(`في المشروع ${st.dirtyCount} تغييراً غير مودَع على الفرع «${st.branch}».`);
  if (!hasOrigin(projectPath)) throw new Error('لا مستودع بعيد (origin) لهذا المشروع على هذا الجهاز.');
  try {
    git(projectPath, ['fetch', '--quiet', 'origin', `refs/heads/${branch}:refs/remotes/origin/${branch}`], 90000);
  } catch (err) {
    throw new Error(`تعذّر جلب الفرع ${branch}: ${gitError(err)}`);
  }
  if (hasBranch(projectPath, branch)) {
    git(projectPath, ['switch', '--quiet', branch]);
    try {
      git(projectPath, ['merge', '--ff-only', '--quiet', `origin/${branch}`]);
    } catch {
      throw new Error(`الفرع ${branch} على هذا الجهاز افترق عن المرفوع. أكمل على الجهاز الآخر، أو احذف الفرع المحلي.`);
    }
  } else {
    git(projectPath, ['switch', '--quiet', '-c', branch, '--track', `origin/${branch}`]);
  }
  return headOf(projectPath);
}

/** نتيجة الدمج في الفرع الرئيسي */
export interface MergeResult {
  commit: string;
  pushed: boolean;
  noteAr: string;
  /** 5.7.1: الفرع كان مدموجاً من قبل (على جهاز آخر على الأرجح): لا إيداع جديد */
  alreadyMerged?: boolean;
}

/**
 * Hint بالعربي: دمج فرع المهمة في الفرع الرئيسي (--no-ff) ثم رفعه، بضغطة القائد وحدها بعد الاعتماد النهائي.
 *               يحدّث الرئيسي من origin أولاً (تقديم سريع)، ويستعمل الفرع المرفوع إن لم يكن محلياً. وعند التعارض يُلغى الدمج
 *               كاملاً (لا يبقى المستودع في منتصفه) ويُشرح السبب.
 */
export function mergeTaskBranch(projectPath: string, base: string, branch: string, title: string): MergeResult {
  if (!TASK_BRANCH.test(branch) || !ANY_BRANCH.test(base) || /^sb\//.test(base)) throw new Error('فرع غير صالح للدمج.');
  const st = gitState(projectPath);
  if (!st.isRepo) throw new Error(st.problemAr ?? 'المشروع ليس مستودع Git.');
  if (st.dirtyCount) throw new Error(`في المشروع ${st.dirtyCount} تغييراً غير مودَع على الفرع «${st.branch}»: أودِعها أو احفظها جانباً أولاً.`);
  const remote = hasOrigin(projectPath);
  if (remote) {
    try {
      git(projectPath, ['fetch', '--quiet', 'origin'], 90000);
    } catch (err) {
      throw new Error(`تعذّر جلب آخر التحديثات: ${gitError(err)}`);
    }
  }
  if (!hasBranch(projectPath, base)) {
    if (remote && headOf(projectPath, `refs/remotes/origin/${base}`)) git(projectPath, ['branch', '--quiet', '--track', base, `origin/${base}`]);
    else throw new Error(`الفرع الرئيسي «${base}» غير موجود.`);
  }
  const source = hasBranch(projectPath, branch) ? branch : remote && headOf(projectPath, `refs/remotes/origin/${branch}`) ? `origin/${branch}` : '';
  if (!source) throw new Error(`فرع المهمة ${branch} غير موجود هنا ولا على المستودع البعيد.`);
  // فرع المهمة المحلي متأخر عن المرفوع؟ يُدمج المرفوع (الأحدث)
  const mergeRef = source === branch && remote && headOf(projectPath, `refs/remotes/origin/${branch}`) && headOf(projectPath, `refs/remotes/origin/${branch}`) !== headOf(projectPath, `refs/heads/${branch}`)
    ? (() => {
        try {
          git(projectPath, ['merge-base', '--is-ancestor', branch, `origin/${branch}`]);
          return `origin/${branch}`;
        } catch {
          return branch;
        }
      })()
    : source;
  git(projectPath, ['switch', '--quiet', base]);
  if (remote && headOf(projectPath, `refs/remotes/origin/${base}`)) {
    try {
      git(projectPath, ['merge', '--ff-only', '--quiet', `origin/${base}`]);
    } catch {
      throw new Error(`الفرع الرئيسي «${base}» على هذا الجهاز افترق عن المرفوع: وحّدهما أولاً.`);
    }
  }
  // 5.7.1: دُمج من قبل (جهاز آخر سبق، والمزامنة لم توصل الخبر بعد)؟ لا دمج ثانٍ ولا رسالة نجاح كاذبة
  try {
    git(projectPath, ['merge-base', '--is-ancestor', mergeRef, base]);
    return { commit: headOf(projectPath), pushed: remote, noteAr: `كان فرع المهمة مدموجاً في «${base}» من قبل (على جهاز آخر على الأرجح)، فلا دمج ثانٍ.`, alreadyMerged: true };
  } catch {
    // لم يُدمج بعد
  }
  try {
    git(projectPath, ['merge', '--no-ff', '--quiet', '-m', `Second Brain: دمج «${title.slice(0, 120)}» (${branch})`, mergeRef], 60000);
  } catch (err) {
    try {
      git(projectPath, ['merge', '--abort']);
    } catch {
      // لا دمج جارٍ
    }
    throw new Error(`تعارض عند الدمج في «${base}»: ${gitError(err)}. أُلغي الدمج كاملاً، والمستودع كما كان. حلّه يدوياً أو أعد المهمة.`);
  }
  const commit = headOf(projectPath);
  if (!remote) return { commit, pushed: false, noteAr: 'دُمج محلياً (لا مستودع بعيد).' };
  try {
    git(projectPath, ['push', '--quiet', 'origin', `refs/heads/${base}:refs/heads/${base}`], 90000);
    return { commit, pushed: true, noteAr: '' };
  } catch (err) {
    return { commit, pushed: false, noteAr: `دُمج محلياً، وتعذّر رفع «${base}»: ${gitError(err)}. ارفعه بنفسك (git push).` };
  }
}
