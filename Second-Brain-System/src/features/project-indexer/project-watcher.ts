/**
 * ============================================================================
 * الملف: src/features/project-indexer/project-watcher.ts
 * القسم: Features -> Project Indexer (المراقب الدوري للمشاريع)
 * Hint بالعربي: يعيد فحص كل المشاريع على فترات (15 دقيقة افتراضياً) ويحدّث Obsidian، ويسحب المحادثات
 *               الجديدة تزايدياً. إذا كانت الخزنة مفتوحة وقت الفحص تُؤمَّن الملفات الحساسة المتغيرة فيها.
 *               المراقب لا يمدّد جلسة الخزنة (لا يمنع القفل التلقائي).
 * ============================================================================
 */

import { loadSystemConfig } from '../../core/config-manager.ts';
import { logSystemError, logSystemInfo } from '../../core/logger.ts';
import { harvestLocalAITranscripts } from '../ai-memory/transcript-harvester.ts';
import type { UnlockedVault } from '../vault/vault-manager.ts';
import { countSecuredFiles, syncProjectWithChanges } from './obsidian-sync.ts';
import { scanAndAnalyzeProject } from './project-scanner.ts';
import { checkWriteAccess } from '../sync/sync-context.ts';
import { computeCodeChangeMarker, isGeneratedDocsOwner, saveCodeChangeMarker } from '../sync/code-ownership.ts';
import * as path from 'node:path';
import { emitAutomationEvent } from '../automation/event-bus.ts';

/**
 * Hint بالعربي: ملخص فحص مشروع واحد.
 */
export interface ProjectRescanSummary {
  id: string;
  name: string;
  critical: number;
  secured: number;
  trackedByGit: string[];
  changes: string[];
  /** جهاز آخر فيه تغيير أحدث في كود المشروع، فهو من يكتب وثائقه المولّدة (2.0) */
  docsOwnedElsewhere?: boolean;
  error?: string;
}

/**
 * Hint بالعربي: دالة إعادة فحص كل المشاريع وتحديث وثائقها (وتأمين ملفاتها إن مُرّرت خزنة مفتوحة).
 *               خطأ في مشروع واحد لا يوقف فحص البقية.
 */
export function rescanAllProjects(vault?: UnlockedVault | null): ProjectRescanSummary[] {
  const config = loadSystemConfig();
  return config.watchedProjects.map((project) => {
    try {
      const report = scanAndAnalyzeProject(project, vault ?? undefined);
      // 2.0: الوثائق المولّدة يكتبها فقط الجهاز صاحب آخر تغيير في كود المشروع (قرار docs/11)
      const marker = computeCodeChangeMarker(project, report);
      saveCodeChangeMarker(path.join(config.paths.rootDir, 'Second-Brain-System', 'data'), project.id, marker);
      if (!isGeneratedDocsOwner(project.id, marker, { vault: vault ?? null })) {
        return { id: project.id, name: project.name, critical: report.criticalFilesFound.length, secured: countSecuredFiles(report), trackedByGit: report.criticalFilesTrackedByGit ?? [], changes: [], docsOwnedElsewhere: true };
      }
      const { changes } = syncProjectWithChanges(project, report);
      return {
        id: project.id,
        name: project.name,
        critical: report.criticalFilesFound.length,
        secured: countSecuredFiles(report),
        trackedByGit: report.criticalFilesTrackedByGit ?? [],
        changes,
      };
    } catch (err) {
      logSystemError('ProjectWatcher', `تعذر فحص المشروع ${project.name}`, err);
      return { id: project.id, name: project.name, critical: 0, secured: 0, trackedByGit: [], changes: [], error: err instanceof Error ? err.message : String(err) };
    }
  });
}

/**
 * Hint بالعربي: 4.6.0: أحداث الأتمتة من ملخص الفحص: «تغيّر مشروع»، و«ظهور ملف حساس» (جديد، أو صار مرفوعاً على Git).
 *               التغييرات يكتبها جهاز واحد (صاحب وثائق المشروع)، فلا يتكرر الحدث على الجهازين. وأسماء الملفات لا تُرسل.
 */
export function emitWatcherEvents(summary: ProjectRescanSummary[]): void {
  for (const s of summary) {
    if (!s.changes.length || s.changes.every((c) => c.startsWith('أول فحص'))) continue;
    emitAutomationEvent({ type: 'project.changed', projectId: s.id, projectName: s.name, changes: s.changes });
    const newFiles = s.changes.find((c) => c.startsWith('ملفات حساسة جديدة:'));
    const tracked = s.changes.find((c) => c.includes('أصبحت مرفوعة على Git'));
    const count = (line: string | undefined) => (line ? (line.match(/`[^`]+`/g) ?? []).length || 1 : 0);
    if (newFiles || tracked) emitAutomationEvent({ type: 'secret.found', projectId: s.id, projectName: s.name, newFiles: count(newFiles), trackedByGit: count(tracked) });
  }
}

/**
 * Hint بالعربي: دالة تشغيل المراقب الدوري. المدخلات: دالة تُرجع الخزنة المفتوحة حالياً (أو null).
 *               المخرجات: runNow لتشغيل دورة فوراً، و stop لإيقاف المراقب.
 */
export function startProjectWatcher(getVault: () => UnlockedVault | null): { runNow: () => void; stop: () => void; intervalMinutes: number } {
  const config = loadSystemConfig();
  const watcher = config.watcher ?? { enabled: true, intervalMinutes: 15, harvestTranscripts: true };
  let running = false;

  const runNow = (): void => {
    if (running) return;
    // وضع القراءة (المرحلة ج): المراقب يكتب في Obsidian المشترك، فلا يعمل إلا على حامل صلاحية الكتابة
    const access = checkWriteAccess();
    if (!access.allowed) {
      logSystemInfo('ProjectWatcher', `دورة المراقبة مؤجلة: ${access.reasonAr}`);
      return;
    }
    running = true;
    try {
      const summary = rescanAllProjects(getVault());
      const changed = summary.filter((s) => s.changes.length).length;
      emitWatcherEvents(summary);
      let harvestNote = '';
      if (watcher.harvestTranscripts) {
        const h = harvestLocalAITranscripts();
        harvestNote = `، محادثات مؤرشفة: ${h.claudeCodeCount + h.antigravityCount}`;
      }
      logSystemInfo('ProjectWatcher', `دورة مراقبة: ${summary.length} مشروع، تغيّر منها ${changed}${harvestNote}.`);
    } catch (err) {
      logSystemError('ProjectWatcher', 'فشلت دورة المراقبة', err);
    } finally {
      running = false;
    }
  };

  if (!watcher.enabled) return { runNow, stop: () => {}, intervalMinutes: 0 };
  const intervalMs = Math.max(1, watcher.intervalMinutes) * 60 * 1000;
  const firstRun = setTimeout(runNow, Math.min(60 * 1000, intervalMs));
  const timer = setInterval(runNow, intervalMs);
  firstRun.unref();
  timer.unref();
  return {
    runNow,
    stop: () => {
      clearTimeout(firstRun);
      clearInterval(timer);
    },
    intervalMinutes: watcher.intervalMinutes,
  };
}
