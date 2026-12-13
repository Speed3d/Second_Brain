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
  problemAr?: string;
}

function git(cwd: string, args: string[], timeoutMs = 20000): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', timeout: timeoutMs, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/**
 * Hint بالعربي: دالة حالة المستودع (قراءة فقط). لا ترمي.
 */
export function gitState(projectPath: string): GitState {
  const base: GitState = { isRepo: false, branch: '', dirtyCount: 0, dirtyFiles: [], hasRemote: false };
  if (!projectPath || !fs.existsSync(projectPath)) return { ...base, problemAr: 'مجلد المشروع غير موجود على هذا الجهاز.' };
  try {
    if (git(projectPath, ['rev-parse', '--is-inside-work-tree']) !== 'true') return { ...base, problemAr: 'المشروع ليس مستودع Git.' };
  } catch {
    return { ...base, problemAr: 'المشروع ليس مستودع Git: لا ينتقل عمله بين الأجهزة حتى يصير مستودعاً.' };
  }
  try {
    const branch = git(projectPath, ['branch', '--show-current']);
    const porcelain = git(projectPath, ['status', '--porcelain']).split(/\r?\n/).filter(Boolean);
    const remotes = git(projectPath, ['remote']).split(/\r?\n/).filter(Boolean);
    return {
      isRepo: true,
      branch,
      dirtyCount: porcelain.length,
      dirtyFiles: porcelain.slice(0, 12).map((l) => l.slice(3)),
      hasRemote: remotes.length > 0,
      ...(branch ? {} : { problemAr: 'المستودع ليس على فرع (HEAD منفصل): انتقل إلى فرع أولاً.' }),
    };
  } catch (err) {
    return { ...base, isRepo: true, problemAr: `تعذّرت قراءة حالة Git: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}` };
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
 * Hint بالعربي: دالة إنشاء فرع المهمة من الفرع الحالي والانتقال إليه. ترفض إن كانت تغييرات غير مودَعة،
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
  git(projectPath, ['switch', '-c', branch]);
  return { baseBranch: st.branch, branch };
}
