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
  return execFileSync('git', args, { cwd, encoding: 'utf-8', timeout: timeoutMs, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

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
  if (!/^sb\/[a-z0-9][a-z0-9-]{0,60}$/.test(branch)) throw new Error('اسم فرع المهمة غير صالح.');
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
 * Hint بالعربي: إيداع محلي لكل التغييرات في فرع المهمة (بلا رفع: الرفع في 5.7.0). المخرجات: المعرّف والملفات، أو null بلا تغييرات.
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
