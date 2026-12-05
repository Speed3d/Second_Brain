/**
 * ============================================================================
 * الملف: src/features/automation/alerts-service.ts
 * القسم: Features -> Automation (مركز التنبيهات وخدمة الأتمتة، الإصدار 4.6.0 — docs/12 القسم 4.1)
 * Hint بالعربي: - تحويل الأحداث إلى تنبيهات مشفّرة (مع المهام، وتُزامَن) حسب القواعد ومستوياتها.
 *               - جمع التكرار: الحدث نفسه يزيد عدد تنبيهه غير المقروء (أو المقروء خلال 6 ساعات) ولا يُنشئ غيره.
 *               - القراءة، والتجاهل، والإجراء بموافقة (نسخة احتياطية، أو مهمة) بزر القائد وحده.
 *               - فحص عمر النسخة الاحتياطية وتمرين الاستعادة كل 6 ساعات (أول مرة بعد 3 دقائق من التشغيل).
 *               - تعمل بجلسة القائد وحدها (المفتاح من مفتاح المعرفة)، وتنتظر الأحداث في الذاكرة حتى تُفتح الخزنة.
 * ============================================================================
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadSystemConfig } from '../../core/config-manager.ts';
import { logSystemInfo } from '../../core/logger.ts';
import { findBackupCandidates } from '../../tools/restore-drill.ts';
import { deriveKnowledgeKey } from '../knowledge/knowledge-store.ts';
import { readDeviceInfo, readSyncSettings } from '../sync/sync-context.ts';
import { deriveTaskKey, readTasks, removeTaskRecord, resolveTasksDir, writeTaskValue } from '../tasks/task-store.ts';
import type { UnlockedVault } from '../vault/vault-manager.ts';
import { validateAlert, type AlertRecord, type AutomationPrefs } from './alert-types.ts';
import { emitAutomationEvent, flushAutomationEvents, setAutomationHandler, setAutomationNotifier, type AutomationEvent } from './event-bus.ts';
import { maybeNotify, setNotifyPrefsCache } from './notify-policy.ts';
import { DEDUPE_HOURS, draftAlert, setRuleLevel, type AlertDraft } from './rules-engine.ts';

export const MAX_ALERTS = 300;
export const BACKUP_MAX_DAYS = 7;
export const DRILL_MAX_DAYS = 30;
const PREF_ID = 'PF-automation';

function deviceName(): string {
  const dataDir = path.join(loadSystemConfig().paths.rootDir, 'Second-Brain-System', 'data');
  return readDeviceInfo(dataDir)?.deviceName ?? 'هذا الجهاز';
}

export function automationKey(vault: UnlockedVault | null | undefined): Buffer | null {
  if (!vault || vault.unlockedBy !== 'commander' || !vault.dataKey) return null;
  try {
    return deriveTaskKey(deriveKnowledgeKey(vault.dataKey));
  } catch {
    return null;
  }
}

export function readPrefs(tk: Buffer, dir: string = resolveTasksDir()): AutomationPrefs | null {
  return readTasks(tk, dir).prefs.get(PREF_ID) ?? null;
}

export function saveRuleLevel(tk: Buffer, ruleId: unknown, level: unknown, dir: string = resolveTasksDir(), now: Date = new Date()): AutomationPrefs {
  const saved = writeTaskValue(tk, 'pref', setRuleLevel(readPrefs(tk, dir), ruleId, level, now), dir);
  setNotifyPrefsCache(saved);
  return saved;
}

/**
 * Hint بالعربي: تسجيل تنبيه من مسودة: يُجمع مع تنبيه قائم بالمفتاح نفسه خلال نافذة التكرار (يزيد عدده ويُحدَّث نصه)،
 *               وإلا يُنشأ جديداً. «مراقبة» يُسجَّل مقروءاً. ويُقصّ الأقدم المقروء فوق MAX_ALERTS.
 */
export function recordAlert(tk: Buffer, draft: AlertDraft, dir: string = resolveTasksDir(), now: Date = new Date(), device: string = deviceName()): AlertRecord {
  const data = readTasks(tk, dir);
  const since = now.getTime() - DEDUPE_HOURS * 3600 * 1000;
  const status = draft.level === 'watch' ? 'read' : 'unread';
  // غير المقروء بالمفتاح نفسه يُجمع فيه أياً كان عمره (فلا تتراكم تذكيرات متطابقة)، والمقروء خلال نافذة التكرار وحدها
  const existing = [...data.alerts.values()].find((a) => a.dedupeKey === draft.dedupeKey && (a.status === 'unread' || (a.status === 'read' && Date.parse(a.updatedAt) >= since)));
  let saved: AlertRecord;
  if (existing) {
    saved = writeTaskValue(tk, 'alert', validateAlert({ ...existing, ...draft, status: existing.status === 'unread' ? 'unread' : status, count: existing.count + 1, deviceName: device, updatedAt: now.toISOString() }), dir);
  } else {
    saved = writeTaskValue(
      tk,
      'alert',
      validateAlert({ ...draft, id: `AL-${crypto.randomBytes(6).toString('hex')}`, status, count: 1, deviceName: device, createdAt: now.toISOString(), updatedAt: now.toISOString() }),
      dir
    );
  }
  const all = [...data.alerts.values()];
  if (all.length + 1 > MAX_ALERTS) {
    const old = all.filter((a) => a.status !== 'unread' && a.id !== saved.id).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
    for (const a of old.slice(0, all.length + 1 - MAX_ALERTS)) removeTaskRecord('alert', a.id, dir);
  }
  return saved;
}

/** معالجة حدث واحد مباشرة (للاختبار وللمعالج) */
export function handleEvent(tk: Buffer, event: AutomationEvent, dir: string = resolveTasksDir(), now: Date = new Date(), device?: string): AlertRecord | null {
  const draft = draftAlert(event, readPrefs(tk, dir));
  return draft ? recordAlert(tk, draft, dir, now, device) : null;
}

export function unreadCount(tk: Buffer, dir: string = resolveTasksDir()): { unread: number; important: number } {
  let unread = 0;
  let important = 0;
  for (const a of readTasks(tk, dir).alerts.values()) {
    if (a.status !== 'unread') continue;
    unread++;
    if (a.severity !== 'info') important++;
  }
  return { unread, important };
}

export function setAlertStatus(tk: Buffer, id: string | 'all', status: 'read' | 'dismissed' | 'done', dir: string = resolveTasksDir(), now: Date = new Date()): number {
  const data = readTasks(tk, dir);
  let targets: AlertRecord[];
  if (id === 'all') targets = [...data.alerts.values()].filter((a) => a.status === 'unread');
  else {
    const one = data.alerts.get(id);
    if (!one) throw new Error('التنبيه غير موجود.');
    targets = [one];
  }
  for (const a of targets) writeTaskValue(tk, 'alert', { ...a, status, updatedAt: now.toISOString() }, dir);
  return targets.length;
}

// ===================== الفحص الدوري =====================

function newestMtime(files: string[]): number | null {
  let best: number | null = null;
  for (const f of files) {
    try {
      const t = fs.statSync(f).mtimeMs;
      if (best === null || t > best) best = t;
    } catch {
      // ملف اختفى
    }
  }
  return best;
}

/**
 * Hint بالعربي: فحص عمر أحدث نسخة احتياطية (محلية، والمجلد الإضافي، و Drive) وآخر تمرين استعادة، فيُطلق الحدثان
 *               عند التأخر. يُرجع الأعمار للاختبار.
 */
export function checkBackupAge(now: number = Date.now()): { backupDays: number | null; drillDays: number | null } {
  const { backupDays, drillDays } = backupAges(now);
  if (backupDays === null || backupDays > BACKUP_MAX_DAYS) emitAutomationEvent({ type: 'backup.overdue', ageDays: backupDays }, new Date(now));
  // التمرين يُذكَّر به فقط إن وُجدت نسخة تُمرَّن عليها
  if (backupDays !== null && (drillDays === null || drillDays > DRILL_MAX_DAYS)) emitAutomationEvent({ type: 'drill.overdue', ageDays: drillDays }, new Date(now));
  return { backupDays, drillDays };
}

/** 4.7.0: عمر أحدث نسخة احتياطية وآخر تمرين استعادة بالأيام (بلا أحداث؛ للتقارير وللفحص) */
export function backupAges(now: number = Date.now()): { backupDays: number | null; drillDays: number | null } {
  const config = loadSystemConfig();
  const sync = readSyncSettings();
  const backups = findBackupCandidates({ localDir: config.paths.encryptedBackupsDir, extraDir: config.security?.extraBackupDir, syncFolder: sync.folder || undefined });
  const newest = newestMtime(backups.map((b) => b.filePath));
  const day = 24 * 3600 * 1000;
  const backupDays = newest === null ? null : Math.floor((now - newest) / day);
  const drillsDir = path.join(config.paths.rootDir, 'Second-Brain-System', 'data', 'restore-drills');
  const drills = fs.existsSync(drillsDir) ? fs.readdirSync(drillsDir).map((n) => path.join(drillsDir, n)) : [];
  const lastDrill = newestMtime(drills);
  const drillDays = lastDrill === null ? null : Math.floor((now - lastDrill) / day);
  return { backupDays, drillDays };
}

/**
 * Hint بالعربي: تشغيل الأتمتة مع الخادم: تسجيل المعالج (بجلسة القائد)، ومعالجة المنتظر كل دقيقتين، وفحص النسخ كل 6 ساعات.
 */
export function startAutomation(getVault: () => UnlockedVault | null): { stop: () => void } {
  setAutomationHandler((event, at) => {
    const tk = automationKey(getVault());
    if (!tk) return false;
    setNotifyPrefsCache(readPrefs(tk));
    handleEvent(tk, event, resolveTasksDir(), new Date(at));
    return true;
  });
  // 4.6.1: إشعار النظام عند الإطلاق نفسه، على هذا الجهاز وحده (والخزنة مقفلة أيضاً)
  setAutomationNotifier((event, now) => {
    const r = maybeNotify(event, now);
    if (r === 'sent') logSystemInfo('Automation', `إشعار نظام: ${event.type}`);
  });
  const flush = setInterval(() => {
    const n = flushAutomationEvents();
    if (n) logSystemInfo('Automation', `عولج ${n} حدثاً كانت تنتظر فتح الخزنة.`);
  }, 2 * 60 * 1000);
  const first = setTimeout(() => checkBackupAge(), 3 * 60 * 1000);
  const periodic = setInterval(() => checkBackupAge(), 6 * 3600 * 1000);
  flush.unref();
  first.unref();
  periodic.unref();
  return {
    stop: () => {
      clearInterval(flush);
      clearTimeout(first);
      clearInterval(periodic);
      setAutomationHandler(null);
      setAutomationNotifier(null);
    },
  };
}
