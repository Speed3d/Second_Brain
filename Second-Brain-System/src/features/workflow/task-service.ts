/**
 * ============================================================================
 * الملف: src/features/workflow/task-service.ts
 * القسم: Features -> Workflow (المهمة والفريق، الإصدار 5.5.0 — docs/21 الأقسام 3 و 4.2 و 8)
 * Hint بالعربي: - فريق المشروع الافتراضي (team/<المشروع>)، وتجاوزه لكل مهمة (القرار 6). الأدوار يحددها القائد.
 *               - «➕ مهمة جديدة»: العنوان والهدف، والفريق، ونمط الاعتماد (القرار 7)، والإعادات 1 أو 2 (القرار 8)،
 *                 وجهاز التنفيذ (القرار 10). على هذا الجهاز: فحص المستودع، والتغييرات غير المودَعة توقف الإنشاء حتى
 *                 يختار القائد (القرار 11)، ثم فرع المهمة sb/… (القرار 2). وعلى جهاز آخر: يُنشأ الفرع هناك عند التشغيل (5.8.0).
 *               - المهمة «جاهزة للتشغيل»، ويشغّلها مدير العمل من 5.6.0. وتُكتب في غرفة المشروع.
 * ============================================================================
 */

import * as crypto from 'node:crypto';
import { readBridge, resolveBridgeDir, writeBridgeRecord, type BridgeData } from '../agent-bridge/bridge-store.ts';
import { validateRoles, type TaskRecord, type TeamRecord, type TeamRoles } from '../agent-bridge/bridge-types.ts';
import { postToRoom } from '../project-room/room-service.ts';
import { createTaskBranch, gitState, resolveDirty, taskBranchName, type DirtyAction, type GitState } from './git-ops.ts';

/** الافتراضي حين لا فريق للمشروع بعد (يغيّره القائد في النافذة) */
export const DEFAULT_ROLES: TeamRoles = { plan: 'claude', execute: 'antigravity', review: 'antigravity', audit: 'claude' };

/** خطأ «تغييرات غير مودَعة»: يحمل الحالة ليعرض القائد خياراته الثلاثة */
export class DirtyRepoError extends Error {
  state: GitState;
  constructor(state: GitState) {
    super(`في المشروع ${state.dirtyCount} تغييراً غير مودَع في الفرع «${state.branch}». اختر: أودِعها أولاً، أو احفظها جانباً، أو إلغاء.`);
    this.state = state;
  }
}

/**
 * Hint بالعربي: اسم المحرّك بالعربية للعرض.
 */
export function engineLabelAr(engine: string): string {
  if (engine === 'claude') return 'Claude';
  if (engine === 'antigravity') return 'Antigravity';
  if (engine === 'none') return 'بلا';
  if (engine === 'both') return 'Claude و Antigravity';
  const m = /^local:([^:]+):(.+)$/.exec(engine);
  return m ? `${m[2]} (محلي: ${m[1]})` : engine;
}

export function rolesLineAr(r: TeamRoles): string {
  return `📝 ${engineLabelAr(r.plan)} · 🔧 ${engineLabelAr(r.execute)} · 🔍 ${engineLabelAr(r.review)} · ✅ ${engineLabelAr(r.audit)}`;
}

export function teamOf(data: BridgeData, projectId: string): { roles: TeamRoles; saved: boolean } {
  const t = data.teams.get(projectId);
  return t ? { roles: t.roles, saved: true } : { roles: { ...DEFAULT_ROLES }, saved: false };
}

/**
 * Hint بالعربي: حفظ فريق المشروع الافتراضي.
 */
export function saveTeam(bk: Buffer, projectId: string, roles: unknown, dir: string = resolveBridgeDir(), now: Date = new Date()): TeamRecord {
  return writeBridgeRecord(bk, 'team', { id: projectId, roles: validateRoles(roles), updatedAt: now.toISOString() }, dir);
}

/** مدخلات «➕ مهمة جديدة» */
export interface NewTaskInput {
  projectId: string;
  projectPath: string;
  title: string;
  goal: string;
  roles: unknown;
  useProjectTeam: boolean;
  saveAsProjectTeam: boolean;
  approvalMode: unknown;
  retries: unknown;
  runDevice: { id: string; name: string };
  thisDevice: { id: string; name: string };
  dirtyAction?: DirtyAction | null;
}

/**
 * Hint بالعربي: دالة إنشاء مهمة. على هذا الجهاز: المستودع أولاً، والتغييرات غير المودَعة ترمي DirtyRepoError حتى
 *               يختار القائد، ثم الفرع. المخرجات: المهمة، ووصف ما جرى في Git.
 */
export function createTask(bk: Buffer, input: NewTaskInput, dir: string = resolveBridgeDir(), now: Date = new Date()): { task: TaskRecord; gitNoteAr: string } {
  const data = readBridge(bk, dir);
  const roles = input.useProjectTeam ? teamOf(data, input.projectId).roles : validateRoles(input.roles);
  if (input.saveAsProjectTeam && !input.useProjectTeam) saveTeam(bk, input.projectId, roles, dir, now);
  const id = `W-${crypto.randomBytes(6).toString('hex')}`;
  const title = String(input.title ?? '').trim();
  if (!title) throw new Error('اكتب عنوان المهمة.');
  const here = input.runDevice.id === input.thisDevice.id;
  let branch = '';
  let baseBranch = '';
  const notes: string[] = [];
  if (here) {
    const st = gitState(input.projectPath);
    if (!st.isRepo || st.problemAr) throw new Error(st.problemAr ?? 'المشروع ليس مستودع Git.');
    if (st.dirtyCount) {
      if (!input.dirtyAction) throw new DirtyRepoError(st);
      notes.push(resolveDirty(input.projectPath, input.dirtyAction, title));
    }
    const made = createTaskBranch(input.projectPath, taskBranchName(title, id));
    branch = made.branch;
    baseBranch = made.baseBranch;
    notes.push(`🌿 أُنشئ الفرع ${branch} من ${baseBranch}${st.hasRemote ? '' : '، والمستودع بلا مستودع بعيد: لن ينتقل العمل إلى أجهزتك الأخرى حتى تربطه'}.`);
  } else {
    notes.push(`🖥️ تُنفَّذ على «${input.runDevice.name}»، ويُنشأ فرعها هناك عند التشغيل.`);
  }
  const task = writeBridgeRecord(
    bk,
    'task',
    {
      id,
      projectId: input.projectId,
      title,
      goal: String(input.goal ?? '').trim(),
      roles,
      projectTeam: input.useProjectTeam,
      approvalMode: input.approvalMode === 'every_step' ? 'every_step' : 'plan_and_final',
      retries: input.retries === 2 || input.retries === '2' ? 2 : 1,
      runDevice: input.runDevice,
      branch,
      baseBranch,
      status: 'ready',
      statusNoteAr: 'جاهزة للتشغيل. «مدير العمل» يشغّل الفريق في الإصدار التالي (5.6.0).',
      steps: [],
      waiting: null,
      handoff: null,
      merged: null,
      createdOn: input.thisDevice.name,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    } as TaskRecord,
    dir
  );
  postToRoom(
    bk,
    {
      projectId: input.projectId,
      from: 'assistant',
      device: input.thisDevice.name,
      body: `🛠 مهمة جديدة: «${task.title}»\n${task.goal ? `الهدف: ${task.goal}\n` : ''}الفريق: ${rolesLineAr(task.roles)}\nالاعتماد: ${task.approvalMode === 'every_step' ? 'في كل خطوة' : 'بعد الخطة وفي النهاية'} · الإعادة حتى ${task.retries} · التنفيذ على «${task.runDevice.name}»${task.branch ? ` · الفرع ${task.branch}` : ''}`,
    },
    dir,
    now
  );
  return { task, gitNoteAr: notes.join(' ') };
}

/**
 * Hint بالعربي: إلغاء مهمة (الفرع يبقى في المستودع كما هو، ولا يُحذف شيء).
 */
export function cancelTask(bk: Buffer, id: string, dir: string = resolveBridgeDir(), now: Date = new Date()): TaskRecord {
  const t = readBridge(bk, dir).tasks.get(id);
  if (!t) throw new Error('المهمة غير موجودة.');
  if (t.status === 'cancelled' || t.status === 'done') throw new Error('المهمة منتهية من قبل.');
  return writeBridgeRecord(bk, 'task', { ...t, status: 'cancelled', statusNoteAr: `ألغاها القائد${t.branch ? `، والفرع ${t.branch} باقٍ في المستودع` : ''}.`, updatedAt: now.toISOString() }, dir);
}

/**
 * Hint بالعربي: مهام مشروع للعرض (الأحدث أولاً).
 */
export function listTasks(data: BridgeData, projectId: string): TaskRecord[] {
  return [...data.tasks.values()].filter((t) => t.projectId === projectId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
