/**
 * ============================================================================
 * الملف: src/features/sync/sync-service.ts
 * القسم: Features -> Sync (تنسيق المزامنة للخادم — الإصدار 2.0: الكتابة من كل الأجهزة)
 * Hint بالعربي: نقطة الدخول التي يستدعيها الخادم:
 *               - عند فتح الخزنة: دورة مزامنة (ترحيل من 1.9 مرة واحدة، ثم نشر ودمج) قبل إنشاء الجلسة.
 *               - كل دقيقتين، وعند قفل الخزنة، وبزر «زامن الآن»: دورة مزامنة، وملف حالة الجهاز.
 *               - التعارضات (عرضها وحسمها) والسلة (عرضها والاسترجاع منها).
 *               لا قفل كتابة بعد الآن: كل جهاز يكتب متى شاء (القرار في docs/11، الموضوع 1).
 * ============================================================================
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import { emitAutomationEvent } from '../automation/event-bus.ts';
import * as path from 'node:path';
import { loadSystemConfig, readAppVersion } from '../../core/config-manager.ts';
import { logSystemInfo } from '../../core/logger.ts';
import { describeRestartRequired, getRuntimeVersionStatus } from '../../core/runtime-version.ts';
import { readJsonFileSafe, toSafeFileName, writeFileAtomic } from '../../shared/file-helpers.ts';
import type { VaultSecretItem } from '../../shared/types.ts';
import type { UnlockedVault } from '../vault/vault-manager.ts';
import { cleanSyncLeftovers, findSyncLeftovers, LEGACY_LOCK_DEVICE_ID, lockLegacyClients, resolveAllConflicts, resolveConflict, resolveHeldDeletes, restoreFromTrash, runSyncCycle, type SyncCycleResult } from './multi-writer-sync.ts';
import { recordKind } from './records.ts';
import { buildSyncContext, describeSyncIoError, readDeviceInfo, readSyncSettings, type SyncContext } from './sync-context.ts';
import { getLatestDeviceMetrics, measureNow } from '../devices/device-metrics.ts';
import { commandLogOf, processCommandsFor, readTrust, runBridgeLive, thisDeviceSigner } from '../devices/device-service.ts';
import { deriveBridgeKey } from '../agent-bridge/bridge-store.ts';
import { reportExpiredTaskRun, runRemoteTask } from '../workflow/remote-run.ts';
import { recoverStaleTasks } from '../workflow/task-runner.ts';
import type { CommandLogEntry } from '../devices/device-commands.ts';
import { buildDeviceCenter, type DeviceCenterView } from '../devices/device-center.ts';
import { readDeviceStatuses, resolveDeviceStatusKey, resolveKnowledgeKeyFor, writeDeviceStatus, type DeviceProjectStatus, type DeviceStatusPayload, type DeviceStatusRead } from '../devices/device-status.ts';
import { countConflicts, countHeldIncoming, countTrash, listConflicts, listTrash, readHeldIncoming, readSyncIndex, removeTrashEntry, syncDataDir, type ConflictEntry } from './sync-store.ts';

/** جهاز كما يظهر في صفحة المزامنة */
export interface SyncDeviceView {
  deviceId: string;
  deviceName: string;
  platform: string;
  appVersion?: string;
  lastSeenAt?: string;
  syncFormat?: number;
  isThisDevice: boolean;
  /** 5.0.0: الملف مختوم ولا مفتاح هنا لفكه (الاسم والإصدار غير معروفين) */
  locked?: boolean;
}

/**
 * Hint بالعربي: حالة المزامنة كما تعرضها الواجهة.
 */
export interface SyncStatusView {
  enabled: boolean;
  folder: string;
  folderExists: boolean;
  device: { deviceId: string; deviceName: string; platform: string } | null;
  ready: boolean;
  multiWriter: boolean;
  /** ISS-032: الكود على القرص أحدث من الذي يعمل، والمزامنة متوقفة */
  restartRequired?: boolean;
  problemAr?: string;
  migrated?: boolean;
  lastMergeAt?: string;
  lastPublishAt?: string;
  lastCompactionAt?: string;
  lastError?: string;
  lastWarning?: string;
  conflicts?: number;
  trash?: number;
  /** ISS-028: حذف جماعي بانتظار التأكيد (من هذا الجهاز، أو قادم من جهاز آخر) */
  heldOutgoing?: number;
  heldIncoming?: boolean;
  devices?: SyncDeviceView[];
}

/**
 * Hint بالعربي: مفتاح حالة الأجهزة لسياق المزامنة: من الخزنة المفتوحة، وإلا النسخة المحلية لمفتاح المعرفة على هذا الجهاز.
 */
export function deviceStatusKeyFor(ctx: SyncContext, vault: { dataKey: Buffer } | null | undefined): Buffer | null {
  return resolveDeviceStatusKey(vault, path.join(ctx.dataDir, 'knowledge'));
}

/**
 * Hint بالعربي: دالة قراءة ملفات حالة الأجهزة (5.0.0: مختومة، أو نصية من إصدار قديم) بصيغة صفحة المزامنة.
 */
export function toDeviceView(d: DeviceStatusRead, thisDeviceId: string): SyncDeviceView {
  const s = d.status ?? {};
  return {
    deviceId: d.deviceId,
    deviceName: String(s.deviceName ?? (d.source === 'locked' ? 'جهاز (حالته مشفّرة)' : d.deviceId)),
    platform: String(s.platform ?? ''),
    appVersion: s.appVersion,
    lastSeenAt: d.lastSeenAt ?? s.lastSeenAt,
    syncFormat: d.syncFormat ?? s.syncFormat,
    isThisDevice: d.deviceId === thisDeviceId,
    locked: d.source === 'locked' || undefined,
  };
}

function readDevices(ctx: SyncContext, vault: { dataKey: Buffer } | null | undefined): SyncDeviceView[] {
  return readDeviceStatuses(ctx.syncRoot, deviceStatusKeyFor(ctx, vault)).map((d) => toDeviceView(d, ctx.device.deviceId));
}

/**
 * Hint بالعربي: دالة حالة المزامنة الكاملة (بلا أي تعديل).
 */
export function getSyncStatus(vault: { dataKey: Buffer } | null = null): SyncStatusView {
  const settings = readSyncSettings();
  const dataDir = path.join(loadSystemConfig().paths.rootDir, 'Second-Brain-System', 'data');
  const device = readDeviceInfo(dataDir);
  const view: SyncStatusView = {
    enabled: settings.enabled,
    folder: settings.folder,
    folderExists: Boolean(settings.folder) && fs.existsSync(settings.folder),
    device,
    ready: false,
    multiWriter: true,
  };
  if (!settings.enabled) return { ...view, problemAr: 'المزامنة مطفأة على هذا الجهاز.' };
  const stale = describeRestartRequired();
  if (stale) return { ...view, restartRequired: true, problemAr: `⏸️ ${stale}` };
  if (!device) return { ...view, problemAr: 'هذا الجهاز بلا هوية. شغّل المثبّت (install-windows.ps1 أو install-macos.sh) مرة واحدة.' };
  if (!view.folderExists) return { ...view, problemAr: 'مجلد المزامنة غير موجود. تأكد أن Google Drive for desktop يعمل وأن المسار صحيح.' };
  const ctx = buildSyncContext()!;
  try {
    const index = readSyncIndex(ctx);
    return {
      ...view,
      ready: true,
      migrated: Boolean(index),
      lastMergeAt: index?.lastMergeAt,
      lastPublishAt: index?.lastPublishAt,
      lastCompactionAt: index?.lastCompactionAt,
      lastError: index?.lastError,
      lastWarning: index?.lastWarning,
      conflicts: countConflicts(ctx),
      trash: countTrash(ctx),
      heldOutgoing: index?.heldDeletes?.keys.length ?? 0,
      heldIncoming: countHeldIncoming(ctx),
      devices: readDevices(ctx, vault),
      problemAr: index ? undefined : 'لم يُرحَّل هذا الجهاز إلى المزامنة الجديدة بعد: افتح الخزنة بكلمة المرور الرئيسية فيتم ذلك تلقائياً.',
    };
  } catch (err) {
    return { ...view, problemAr: describeSyncIoError(err) };
  }
}

/**
 * Hint بالعربي: مشاريع هذا الجهاز: كل مشروع مُراقَب، وهل مجلده موجود هنا، وآخر تغيير كود فيه.
 */
export function listDeviceProjects(markers: Record<string, string>): DeviceProjectStatus[] {
  return loadSystemConfig().watchedProjects.map((p) => {
    let present = false;
    try {
      present = Boolean(p.path) && fs.statSync(p.path).isDirectory();
    } catch {
      present = false;
    }
    return { id: p.id, name: p.name, present, lastCodeChangeAt: markers[p.id] };
  });
}

/**
 * Hint بالعربي: دالة كتابة ملف حالة هذا الجهاز في devices/ (لمركز الأجهزة على كل جهاز).
 *               5.0.0: مختوم بمفتاح حالة الأجهزة (قرار القائد 2026-12-12)، ومعه المقاييس والمشاريع وحالة الخزنة.
 */
export function buildDevicePayload(ctx: SyncContext, vault: { dataKey: Buffer } | null = null): DeviceStatusPayload {
  const index = readSyncIndex(ctx);
  const markers = readJsonFileSafe<Record<string, string>>(path.join(syncDataDir(ctx), 'code-markers.json'), {});
  const runtime = getRuntimeVersionStatus();
  const payload: DeviceStatusPayload = {
    ...ctx.device,
    appVersion: readAppVersion(),
    runningVersion: runtime.runningVersion,
    restartRequired: runtime.restartRequired,
    syncFormat: index ? 2 : 1,
    lastSeenAt: new Date().toISOString(),
    lastMergeAt: index?.lastMergeAt,
    lastPublishAt: index?.lastPublishAt,
    openConflicts: countConflicts(ctx),
    vaultUnlocked: Boolean(vault),
    projectCodeChanges: markers,
    projects: listDeviceProjects(markers),
    metrics: getLatestDeviceMetrics(),
    commandLog: commandLogOf(ctx),
  };
  return payload;
}

/**
 * Hint بالعربي: دالة كتابة ملف حالة هذا الجهاز في devices/ (لمركز الأجهزة على كل جهاز).
 *               5.0.0: مختوم بمفتاح حالة الأجهزة (قرار القائد 2026-12-12)، ومعه المقاييس والمشاريع وحالة الخزنة.
 */
export function writeDeviceStatusFile(ctx: SyncContext, vault: { dataKey: Buffer } | null = null): 'sealed' | 'heartbeat' | 'skipped' {
  return writeDeviceStatus(ctx.syncRoot, buildDevicePayload(ctx, vault), deviceStatusKeyFor(ctx, vault));
}

/** 5.8.2: فحص المهام المنقطعة مرة واحدة بعد بدء الخادم (حين يتاح مفتاح المعرفة) */
let staleTasksChecked = false;

/**
 * Hint بالعربي: دالة معالجة الأوامر الموقّعة الموجّهة لهذا الجهاز (كل 30 ثانية من الخادم). لا ترمي.
 *               «قِس الآن» يعمل دائماً، و«زامن الآن» يحتاج الخزنة مفتوحة هنا. وبعد أي أمر تُكتب الحالة فوراً (فيرى المرسِل النتيجة).
 */
export async function processDeviceCommandsNow(vault: UnlockedVault | null): Promise<CommandLogEntry[]> {
  try {
    const ctx = buildSyncContext();
    if (!ctx || describeRestartRequired()) return [];
    const me = { id: ctx.device.deviceId, name: ctx.device.deviceName };
    const kk = resolveKnowledgeKeyFor(vault, path.join(ctx.dataDir, 'knowledge'));
    // 5.8.2: مهمة بقيت «تعمل» من قبل إعادة التشغيل: تصير متوقفة، ويصل الخبر الأجهزة الأخرى بلا فتح غرفتها هنا
    if (kk && !staleTasksChecked) {
      if (recoverStaleTasks({ bk: deriveBridgeKey(kk), device: me }, null)) runBridgeLive(ctx, vault);
      staleTasksChecked = true;
    }
    const done = await processCommandsFor(ctx, vault, {
      measure: async () => {
        await measureNow();
        return { ok: true, messageAr: '📏 قيس الجهاز وكُتبت حالته.' };
      },
      sync: async () => {
        if (!vault) return { ok: false, messageAr: '🔒 الخزنة مقفلة على هذا الجهاز: لا مزامنة بلا فتحها (كُتبت حالته فقط).' };
        syncTick(vault);
        return { ok: true, messageAr: '🔄 زُومن الجهاز.' };
      },
      // 5.8.0: تشغيل مهمة (أو إيقافها) هنا. يعمل والخزنة مقفلة بالنسخة المحلية لمفتاح المعرفة
      'task-run': async (cmd) => {
        if (!kk) return { ok: false, messageAr: '🔒 مفتاح المعرفة غير متاح على هذا الجهاز: افتح الخزنة مرة بكلمة المرور.' };
        runBridgeLive(ctx, vault); // سجل المهمة وآخر القرارات أولاً
        return runRemoteTask({ bk: deriveBridgeKey(kk), taskId: cmd.taskId ?? '', action: cmd.action === 'stop' ? 'stop' : 'run', device: me, secrets: vault?.secrets ?? [] });
      },
    }, Date.now(), (cmd) => {
      // 5.8.2: أمر وصل متأخراً: السبب في المهمة والغرفة، ثم إلى المرسِل
      if (!kk || cmd.type !== 'task-run') return;
      runBridgeLive(ctx, vault);
      if (reportExpiredTaskRun(deriveBridgeKey(kk), cmd, me)) runBridgeLive(ctx, vault);
    });
    if (done.length) {
      for (const d of done) logSystemInfo('Devices', `أمر «${d.type}» من «${d.fromName ?? d.from}»: ${d.messageAr}`);
      writeDeviceStatusFile(ctx, vault);
    }
    return done;
  } catch (err) {
    logSystemInfo('Devices', `تعذّرت معالجة الأوامر: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

/**
 * Hint بالعربي: دالة مركز الأجهزة: هذا الجهاز حياً، والأجهزة الأخرى من ملفات حالتها (إن كانت المزامنة جاهزة).
 *               والمزامنة مطفأة: هذا الجهاز وحده، مع سبب ذلك.
 */
export function getDeviceCenter(vault: { dataKey: Buffer } | null): DeviceCenterView & { syncReady: boolean; thisDeviceCanSign: boolean; problemAr?: string } {
  const ctx = buildSyncContext();
  if (ctx && fs.existsSync(ctx.syncRoot)) {
    const trust = readTrust(ctx);
    const view = buildDeviceCenter(readDeviceStatuses(ctx.syncRoot, deviceStatusKeyFor(ctx, vault)), buildDevicePayload(ctx, vault), Date.now(), undefined, trust);
    return { ...view, syncReady: true, thisDeviceCanSign: Boolean(thisDeviceSigner(ctx, trust)) };
  }
  const dataDir = path.join(loadSystemConfig().paths.rootDir, 'Second-Brain-System', 'data');
  const device = readDeviceInfo(dataDir) ?? { deviceId: 'this-device', deviceName: os.hostname(), platform: process.platform };
  const markers = readJsonFileSafe<Record<string, string>>(path.join(dataDir, 'sync', 'code-markers.json'), {});
  const runtime = getRuntimeVersionStatus();
  const self: DeviceStatusPayload = {
    ...device,
    appVersion: readAppVersion(),
    runningVersion: runtime.runningVersion,
    restartRequired: runtime.restartRequired,
    lastSeenAt: new Date().toISOString(),
    vaultUnlocked: Boolean(vault),
    projects: listDeviceProjects(markers),
    metrics: getLatestDeviceMetrics(),
  };
  return { ...buildDeviceCenter([], self), syncReady: false, thisDeviceCanSign: false, problemAr: getSyncStatus(vault).problemAr ?? 'المزامنة غير جاهزة: الأجهزة الأخرى لا تظهر هنا.' };
}

/**
 * Hint بالعربي: دالة كتابة حالة الجهاز الآن (بعد أول قياس عند التشغيل). لا ترمي أبداً.
 */
export function refreshDeviceStatusNow(vault: { dataKey: Buffer } | null): void {
  try {
    const ctx = buildSyncContext();
    if (ctx) writeDeviceStatusFile(ctx, vault);
  } catch {
    // لا شيء: الدورة التالية تكتبها
  }
}

function describeCycle(r: SyncCycleResult): string {
  const parts: string[] = [];
  if (r.migrated) parts.push('🎉 رُحّل هذا الجهاز إلى المزامنة الجديدة (الكتابة من كل الأجهزة).');
  if (r.published) parts.push(`⬆️ نُشر ${r.published} تغييراً.`);
  if (r.applied) parts.push(`⬇️ دُمج ${r.applied} تغييراً من الأجهزة الأخرى.`);
  if (r.conflicts) parts.push(`⚠️ ${r.conflicts} تعارضاً جديداً ينتظر قرارك في قسم المزامنة.`);
  parts.push(...r.warnings);
  return parts.join(' ');
}

/**
 * Hint بالعربي: دالة تُستدعى عند فتح الخزنة قبل إنشاء الجلسة: دورة مزامنة كاملة.
 *               لا ترمي أبداً (فشل المزامنة لا يمنع فتح الخزنة)، وتُرجع رسالة لعرضها.
 *               الأسرار تُحدَّث داخل الخزنة المفتوحة نفسها، فلا حاجة لفتحها من جديد.
 */
export function syncOnUnlock(vault: UnlockedVault): { imported: boolean; messageAr?: string } {
  const ctx = buildSyncContext();
  if (!ctx) return { imported: false };
  const stale = describeRestartRequired();
  if (stale) return { imported: false, messageAr: `⏸️ ${stale}` };
  try {
    const r = runSyncCycle(ctx, vault);
    writeDeviceStatusFile(ctx, vault);
    const message = describeCycle(r);
    return { imported: false, messageAr: message ? `🔄 ${message}` : undefined };
  } catch (err) {
    const message = describeSyncIoError(err);
    logSystemInfo('Sync', `تعذرت المزامنة عند فتح الخزنة: ${message}`);
    return { imported: false, messageAr: `⚠️ المزامنة: ${message}` };
  }
}

/**
 * Hint بالعربي: دالة دورية (كل دقيقتين، وعند قفل الخزنة): حالة الجهاز، ودورة مزامنة إن كانت الخزنة مفتوحة.
 *               والخزنة مقفلة: لا يمكن فك أي شيء، فتُكتب حالة الجهاز فقط، ويبقى قفل الأجهزة القديمة قائماً.
 */
export function syncTick(activeVault: UnlockedVault | null): void {
  const ctx = buildSyncContext();
  if (!ctx) return;
  // ISS-032: كود قديم في الذاكرة ← لا دمج ولا نشر (قد يطبّق تغييرات بصيغة لا يفهمها، كما في ISS-028).
  // تُكتب حالة الجهاز فقط، فترى الأجهزة الأخرى أنه يحتاج إعادة تشغيل.
  if (describeRestartRequired()) {
    try {
      writeDeviceStatusFile(ctx, activeVault);
    } catch {
      // لا شيء
    }
    return;
  }
  try {
    if (activeVault) {
      const r = runSyncCycle(ctx, activeVault);
      if (r.published || r.applied || r.conflicts) logSystemInfo('Sync', describeCycle(r));
      // 4.6.0: تعارض جديد حدث لقاعدة «فشل المزامنة أو تعارض»
      if (r.conflicts) emitAutomationEvent({ type: 'sync.conflict', count: r.conflicts });
    } else if (readSyncIndex(ctx)) {
      lockLegacyClients(ctx);
    }
    writeDeviceStatusFile(ctx, activeVault);
    // 5.1.0: قناة الجسر (تعمل والخزنة مقفلة بالنسخة المحلية لمفتاح المعرفة)
    const live = runBridgeLive(ctx, activeVault);
    if (live.applied?.written) logSystemInfo('Devices', `قناة الجسر: دُمج ${live.applied.written} سجلاً من ${live.applied.devices} جهاز.`);
    if (live.applied?.rejected.length) logSystemInfo('Devices', `قناة الجسر رفضت: ${live.applied.rejected.join('، ').slice(0, 300)}`);
  } catch (err) {
    const reasonAr = describeSyncIoError(err);
    logSystemInfo('Sync', `المزامنة الدورية: ${reasonAr}`);
    emitAutomationEvent({ type: 'sync.failed', reasonAr: reasonAr.slice(0, 500) });
  }
}

function requireCtx(): SyncContext {
  const ctx = buildSyncContext();
  if (!ctx) throw new Error(getSyncStatus().problemAr ?? 'المزامنة غير جاهزة.');
  return ctx;
}

function withSyncErrors<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    throw new Error(describeSyncIoError(err));
  }
}

/**
 * Hint بالعربي: دالة «زامن الآن»: دورة فورية بدل انتظار الدقيقتين.
 */
export function syncNow(vault: UnlockedVault): { messageAr: string } {
  return withSyncErrors(() => {
    const stale = describeRestartRequired();
    if (stale) throw new Error(stale);
    const ctx = requireCtx();
    const r = runSyncCycle(ctx, vault);
    writeDeviceStatusFile(ctx, vault);
    return { messageAr: describeCycle(r) || '✅ كل شيء مُزامَن: لا تغييرات جديدة هنا أو على الأجهزة الأخرى.' };
  });
}

/** معاينة نسخة في تعارض (الأسرار تُعرض بلا قيمتها) */
interface ConflictPreview {
  text: string;
  sizeBytes: number;
}

function previewContent(key: string, base64: string | null): ConflictPreview | null {
  if (base64 === null) return null;
  const buf = Buffer.from(base64, 'base64');
  const kind = recordKind(key);
  if (kind === 'secret') {
    try {
      const s = JSON.parse(buf.toString('utf8')) as VaultSecretItem;
      return {
        text: `العنوان: ${s.title}\nالمستخدم: ${s.usernameOrEmail ?? '—'}\nالرابط: ${s.url ?? '—'}\nالقيمة: (مخفية، ${s.secretValue.length} حرفاً)\nآخر تعديل: ${s.updatedAt}`,
        sizeBytes: buf.length,
      };
    } catch {
      return { text: '(سرّ غير مقروء)', sizeBytes: buf.length };
    }
  }
  if (kind === 'conv') return { text: '(محادثة مشفّرة)', sizeBytes: buf.length };
  if (kind === 'flog') return { text: '(خطوة مشفّرة من سجل الطوارئ)', sizeBytes: buf.length };
  const text = buf.toString('utf8');
  const printable = !/[\u0000-\u0008\u000e-\u001f]/.test(text.slice(0, 2000));
  return { text: printable ? text.slice(0, 4000) : '(ملف ثنائي)', sizeBytes: buf.length };
}

/** تعارض كما يظهر في الواجهة */
export interface ConflictView {
  id: string;
  key: string;
  kind: ConflictEntry['kind'];
  createdAt: string;
  otherDevice: string;
  keptSide: ConflictEntry['keptSide'];
  sideFile?: string;
  current: ConflictPreview | null;
  other: ConflictPreview | null;
}

/**
 * Hint بالعربي: دالة سرد التعارضات المفتوحة مع معاينة النسختين.
 */
export function listSyncConflicts(vault: UnlockedVault): ConflictView[] {
  const ctx = requireCtx();
  const secrets = new Map(vault.secrets.map((s) => [`secret:${s.id}`, s]));
  return listConflicts(ctx, vault.dataKey).map((c) => {
    let current: ConflictPreview | null = null;
    const kind = recordKind(c.key);
    if (kind === 'secret') {
      const s = secrets.get(c.key);
      current = s ? previewContent(c.key, Buffer.from(JSON.stringify(s)).toString('base64')) : null;
    } else if (kind === 'obs') {
      const file = path.join(ctx.obsidianDir, c.key.slice('obs:'.length));
      current = fs.existsSync(file) ? previewContent(c.key, fs.readFileSync(file).toString('base64')) : null;
    } else {
      current = { text: '(النسخة الحالية على هذا الجهاز)', sizeBytes: 0 };
    }
    return {
      id: c.id,
      key: c.key,
      kind: c.kind,
      createdAt: c.createdAt,
      otherDevice: c.otherDevice,
      keptSide: c.keptSide,
      sideFile: c.sideFile,
      current,
      other: previewContent(c.key, c.otherContent),
    };
  });
}

/**
 * Hint بالعربي: دالة حسم تعارض: keep = تبقى النسخة الحالية، other = تُعتمد الأخرى. ثم دورة مزامنة لنشر القرار.
 */
export function resolveSyncConflict(vault: UnlockedVault, id: string, choice: 'keep' | 'other'): { messageAr: string } {
  return withSyncErrors(() => {
    const ctx = requireCtx();
    resolveConflict(ctx, vault, id, choice);
    if (!describeRestartRequired()) runSyncCycle(ctx, vault);
    return { messageAr: choice === 'keep' ? '✅ بقيت النسخة الحالية، ونُقلت الأخرى إلى السلة 30 يوماً.' : '✅ اعتُمدت النسخة الأخرى، ونُقلت الحالية إلى السلة 30 يوماً.' };
  });
}

/**
 * Hint بالعربي: 5.6.3: حسم كل التعارضات دفعة واحدة (الأسرار مستثناة)، ثم دورة مزامنة لنشر القرار.
 */
export function resolveAllSyncConflicts(vault: UnlockedVault, mode: { kind: 'keep' } | { kind: 'device'; device: string }): { messageAr: string } {
  return withSyncErrors(() => {
    const ctx = requireCtx();
    const r = resolveAllConflicts(ctx, vault, mode);
    if (r.resolved && !describeRestartRequired()) runSyncCycle(ctx, vault);
    const parts = [`✅ حُسم ${r.resolved} تعارضاً، والنسخ الأخرى في السلة 30 يوماً.`];
    if (r.skippedSecrets) parts.push(`🔑 ${r.skippedSecrets} في الأسرار تبقى لقرارك واحداً واحداً.`);
    if (r.untouched) parts.push(`${r.untouched} لا تخص هذا الجهاز بقيت مفتوحة.`);
    return { messageAr: parts.join(' ') };
  });
}

/**
 * Hint بالعربي: 5.6.3: مخلّفات المزامنة (النسخ الجانبية القديمة، ووثائق مشروع مولّدة في مجلد قديم).
 */
export function listSyncLeftovers(vault: UnlockedVault): { sideFiles: string[]; staleDocs: string[] } {
  const ctx = requireCtx();
  const r = findSyncLeftovers(ctx, vault);
  const strip = (k: string): string => k.slice('obs:'.length);
  return { sideFiles: r.sideFiles.map(strip), staleDocs: r.staleDocs.map(strip) };
}

export function cleanSyncLeftoversNow(vault: UnlockedVault): { messageAr: string } {
  return withSyncErrors(() => {
    const ctx = requireCtx();
    const n = cleanSyncLeftovers(ctx, vault);
    if (n && !describeRestartRequired()) runSyncCycle(ctx, vault);
    return { messageAr: n ? `🧹 نُقل ${n} ملفاً إلى السلة (30 يوماً)، وتُحذف من أجهزتك الأخرى بالمزامنة.` : 'لا مخلّفات للتنظيف.' };
  });
}

/**
 * Hint بالعربي: دالة سرد السلة (بلا محتوى الأسرار).
 */
export function listSyncTrash(vault: UnlockedVault): Array<{ id: string; key: string; deletedAt: string; deletedBy: string; label: string }> {
  const ctx = requireCtx();
  return listTrash(ctx, vault.dataKey).map((t) => {
    let label = t.key;
    if (recordKind(t.key) === 'secret') {
      try {
        label = `سرّ: ${(JSON.parse(Buffer.from(t.content, 'base64').toString('utf8')) as VaultSecretItem).title}`;
      } catch {
        label = 'سرّ';
      }
    } else if (recordKind(t.key) === 'obs') label = `Obsidian: ${t.key.slice(4)}`;
    else if (recordKind(t.key) === 'conv') label = 'محادثة';
    else if (recordKind(t.key) === 'flog') label = 'خطوة من سجل الطوارئ';
    else if (recordKind(t.key) === 'project') label = `مشروع: ${t.key.slice(8)}`;
    else if (recordKind(t.key) === 'memory') label = `ذاكرة: ${t.key.slice(7)}`;
    return { id: t.id, key: t.key, deletedAt: t.deletedAt, deletedBy: t.deletedBy, label };
  });
}

/**
 * Hint بالعربي: دالة استرجاع عنصر من السلة ثم نشره (فيعود على كل الأجهزة).
 */
export function restoreSyncTrash(vault: UnlockedVault, id: string): { messageAr: string } {
  return withSyncErrors(() => {
    const ctx = requireCtx();
    const entry = listTrash(ctx, vault.dataKey).find((t) => t.id === id);
    if (!entry) throw new Error('العنصر غير موجود في السلة.');
    restoreFromTrash(ctx, vault, entry);
    removeTrashEntry(ctx, id);
    if (!describeRestartRequired()) runSyncCycle(ctx, vault);
    return { messageAr: '♻️ استُرجع العنصر، ونُشر فيعود على الأجهزة الأخرى أيضاً.' };
  });
}

/** حذف جماعي معلّق كما تعرضه الواجهة */
export interface HeldDeletesView {
  outgoing: { count: number; reasonAr: string; detectedAt: string; sample: string[] } | null;
  incoming: Array<{ deviceName: string; reasonAr: string; detectedAt: string; count: number; sample: string[] }>;
}

function labelKey(key: string): string {
  const kind = recordKind(key);
  return kind === 'obs' ? key.slice(4) : kind === 'secret' ? 'سرّ في الخزنة' : key;
}

/**
 * Hint بالعربي: دالة عرض الحذف الجماعي المعلّق (ISS-028).
 */
export function listHeldDeletes(vault: UnlockedVault): HeldDeletesView {
  const ctx = requireCtx();
  const index = readSyncIndex(ctx);
  const held = index?.heldDeletes;
  return {
    outgoing: held ? { count: held.keys.length, reasonAr: held.reasonAr, detectedAt: held.detectedAt, sample: held.keys.slice(0, 8).map(labelKey) } : null,
    incoming: readHeldIncoming(ctx, vault.dataKey).map((h) => ({ deviceName: h.deviceName, reasonAr: h.reasonAr, detectedAt: h.detectedAt, count: h.changes.length, sample: h.changes.slice(0, 8).map((c) => labelKey(c.key)) })),
  };
}

/**
 * Hint بالعربي: دالة حسم الحذف الجماعي المعلّق ثم دورة مزامنة لنشر القرار.
 */
export function resolveSyncHeldDeletes(vault: UnlockedVault, direction: 'outgoing' | 'incoming', action: 'confirm' | 'reject'): { messageAr: string } {
  return withSyncErrors(() => {
    const ctx = requireCtx();
    const n = resolveHeldDeletes(ctx, vault, direction, action);
    if (!describeRestartRequired()) runSyncCycle(ctx, vault);
    const msg =
      direction === 'outgoing'
        ? action === 'confirm'
          ? `🗑️ نُشر حذف ${n} عنصراً إلى كل الأجهزة (وتبقى في السلة 30 يوماً).`
          : `♻️ أُعيد ${n} عنصراً إلى هذا الجهاز، ولم يُنشر أي حذف.`
        : action === 'confirm'
          ? `🗑️ طُبّق الحذف القادم هنا (${n} عنصراً، في السلة 30 يوماً).`
          : `♻️ بقيت ${n} عنصراً هنا، وستعود إلى الجهاز الآخر أيضاً.`;
    return { messageAr: msg };
  });
}

/** معرّف قفل الأجهزة القديمة (للواجهة: لا يُعرض كجهاز) */
export { LEGACY_LOCK_DEVICE_ID };
