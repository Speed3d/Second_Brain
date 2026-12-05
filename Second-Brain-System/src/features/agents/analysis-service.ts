/**
 * ============================================================================
 * الملف: src/features/agents/analysis-service.ts
 * القسم: Features -> Agents (جمع البيانات وحفظ التحليل الشامل، الإصدار 4.8.0)
 * Hint بالعربي: - collectAgentInputs: لقطة البيانات للقراءة فقط: فحص المشاريع **بلا خزنة** (فلا تأمين ولا كتابة)،
 *                 والمهام، والمعرفة وقائمة المراجعة، وعمر النسخ، والمصادقة الثنائية.
 *               - analyzeAndSave: يشغّل المنسّق ثم يحفظ النتيجة مشفّرة مع المهام (تُزامَن task:analysis/<id>).
 *               يعمل بضغطة القائد وحدها (قرار القائد: لا ذكاء تلقائياً، ولا جدولة للتحليل).
 * ============================================================================
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadSystemConfig } from '../../core/config-manager.ts';
import { backupAges } from '../automation/alerts-service.ts';
import { describeTwoFactor } from '../auth/two-factor.ts';
import { readKnowledgeGraph, resolveKnowledgeDir } from '../knowledge/knowledge-store.ts';
import type { ExtractionChat } from '../knowledge/extraction-service.ts';
import { scanAndAnalyzeProject } from '../project-indexer/project-scanner.ts';
import { readDeviceInfo } from '../sync/sync-context.ts';
import { readTasks, removeTaskRecord, resolveTasksDir, writeTaskValue } from '../tasks/task-store.ts';
import { localDay } from '../tasks/task-types.ts';
import { criticalFileVaultState, type UnlockedVault } from '../vault/vault-manager.ts';
import type { AgentInputs, ProjectFacts } from './agent-roles.ts';
import { runAnalysis } from './agent-orchestrator.ts';
import { ANALYSIS_ID, type AnalysisRecord, type OptionalRoleId } from './agent-types.ts';

export function newAnalysisId(): string {
  return `AN-${crypto.randomBytes(6).toString('hex')}`;
}

function deviceName(): string {
  return readDeviceInfo(path.join(loadSystemConfig().paths.rootDir, 'Second-Brain-System', 'data'))?.deviceName ?? 'هذا الجهاز';
}

/**
 * حقائق المشاريع من الفحص (قراءة فقط: يُفحص بلا خزنة، فلا يُؤمَّن شيء ولا يُكتب).
 * والتأمين يُقرأ من الخزنة المفتوحة: الملف مؤمَّن إن كان فيها بمحتواه الحالي.
 */
export function collectProjectFacts(vault: UnlockedVault | null = null): ProjectFacts[] {
  return loadSystemConfig().watchedProjects.map((p) => {
    const exists = fs.existsSync(p.path);
    const base: ProjectFacts = { id: p.id, name: p.name, status: p.status ?? 'active', exists, isRepo: false, stack: [], lastCommitDate: null, uncommittedChanges: null, critical: 0, secured: 0, trackedByGit: 0, monthlyIncome: p.monthlyIncome ?? '' };
    if (!exists) return base;
    try {
      const r = scanAndAnalyzeProject(p);
      return {
        ...base,
        isRepo: Boolean(r.gitBranch || r.lastCommitHash),
        stack: r.detectedStack,
        lastCommitDate: r.lastCommitDate ?? null,
        uncommittedChanges: r.uncommittedChanges ?? null,
        critical: r.criticalFilesFound.length,
        secured: vault ? r.criticalFilesFound.filter((c) => criticalFileVaultState(vault, p.id, c.absolutePath) === 'secured').length : 0,
        trackedByGit: (r.criticalFilesTrackedByGit ?? []).length,
      };
    } catch {
      return base;
    }
  });
}

export function collectAgentInputs(tk: Buffer, kk: Buffer, vault: UnlockedVault | null, opts: { tasksDir?: string; knowledgeDir?: string; now?: Date } = {}): AgentInputs {
  const now = opts.now ?? new Date();
  let knowledge: AgentInputs['knowledge'] = null;
  try {
    const g = readKnowledgeGraph(kk, opts.knowledgeDir ?? resolveKnowledgeDir());
    knowledge = { nodes: [...g.nodes.values()], pendingReviews: [...g.reviews.values()].filter((r) => r.status === 'pending').length };
  } catch {
    knowledge = null;
  }
  let twoFactor: boolean | null = null;
  try {
    twoFactor = vault ? describeTwoFactor(vault).enabled : null;
  } catch {
    twoFactor = null;
  }
  const { backupDays, drillDays } = backupAges(now.getTime());
  return {
    today: localDay(now),
    projects: collectProjectFacts(vault),
    tasks: readTasks(tk, opts.tasksDir ?? resolveTasksDir()),
    knowledge,
    backupAgeDays: backupDays,
    drillAgeDays: drillDays,
    twoFactor,
  };
}

/**
 * Hint بالعربي: تشغيل التحليل وحفظه. المدخلات قابلة للحقن للاختبار.
 */
export async function analyzeAndSave(
  tk: Buffer,
  inputs: AgentInputs,
  opts: { optional?: OptionalRoleId[]; chat: ExtractionChat | null; signal?: AbortSignal; tasksDir?: string; timeoutMs?: number; clock?: () => number; device?: string }
): Promise<AnalysisRecord> {
  const record = await runAnalysis(inputs, { id: newAnalysisId(), optional: opts.optional, chat: opts.chat, signal: opts.signal, timeoutMs: opts.timeoutMs, clock: opts.clock, device: opts.device ?? deviceName() });
  return writeTaskValue(tk, 'analysis', record, opts.tasksDir ?? resolveTasksDir()) as AnalysisRecord;
}

export function listAnalyses(tk: Buffer, dir: string = resolveTasksDir()): AnalysisRecord[] {
  return [...readTasks(tk, dir).analyses.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function deleteAnalysis(tk: Buffer, id: string, dir: string = resolveTasksDir()): boolean {
  if (!ANALYSIS_ID.test(id)) throw new Error('معرّف التحليل غير صالح.');
  return removeTaskRecord('analysis', id, dir);
}
