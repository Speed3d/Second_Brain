/**
 * ============================================================================
 * الملف: src/features/devices/device-commands.ts
 * القسم: Features -> Devices (الأوامر الموقّعة بين الأجهزة، الإصدار 5.1.0 — docs/12 القسم 5.2)
 * Hint بالعربي: أمر من جهاز إلى آخر عبر Drive: Second-Brain-Sync/commands/<الهدف>/<المعرّف>.json
 *               - الأمر {id, from, to, type, issuedAt, expiresAt (5 دقائق), nonce} موقّع بمفتاح الجهاز المرسِل،
 *                 ثم يُختم (الأمر وتوقيعه) بمفتاح الأوامر المشتق من مفتاح المعرفة، فلا يقرأ Google نوعه.
 *               - المستقبِل يرفض: ما لا يُفك، وغير الموقّع أو بتوقيع خاطئ، ومن جهاز غير معتمد أو أُلغي اعتماده،
 *                 والموجّه لغيره، والمنتهي، والقادم من المستقبل (أكثر من دقيقتين)، والمكرر (nonce رآه من قبل).
 *               - كل ملف يُعالَج يُحذف (نُفّذ أو رُفض)، والنتيجة في سجل أوامر الجهاز (يظهر في حالته المشفّرة).
 *               - الأوامر الآن آمنة فقط: «measure» (قِس الآن) و «sync» (زامن الآن). الحساسة (قوة الكرت) في 5.10.0.
 *               - 5.8.0: «task-run» يشغّل مهمة (أو يوقفها) على جهاز تنفيذها، ومعه معرّف المهمة والفعل (run أو stop) داخل التوقيع.
 *                 يُرسَل بعد كلمة المرور الرئيسية على الجهاز المرسِل (بدء المهمة عن بُعد)، أو مع قرار القائد على خطوة.
 * ============================================================================
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { openWithKey, sealWithKey } from '../../core/crypto-engine.ts';
import { readJsonFileSafe, removePathSync, toSafeFileName, writeFileAtomic } from '../../shared/file-helpers.ts';
import type { SealedData } from '../../shared/types.ts';
import { verifySignature, type DeviceSigner } from './device-keys.ts';
import { activeTrustFor, type TrustRecord } from './device-trust.ts';

export const COMMAND_TYPES = ['measure', 'sync', 'task-run'] as const;
export type CommandType = (typeof COMMAND_TYPES)[number];
export const COMMAND_LABELS_AR: Record<CommandType, string> = { measure: '📏 قِس الآن', sync: '🔄 زامن الآن', 'task-run': '🛠 شغّل مهمة' };
/** 5.8.0: فعل أمر المهمة */
export type TaskRunAction = 'run' | 'stop';
const TASK_ID = /^W-[a-f0-9]{12}$/;
export const COMMAND_TTL_MS = 5 * 60 * 1000;
const FUTURE_SKEW_MS = 2 * 60 * 1000;
const CK_INFO = Buffer.from('second-brain-device-commands-v1', 'utf-8');
const FORMAT = 'second-brain-device-command';

export interface DeviceCommand {
  id: string;
  from: string;
  to: string;
  type: CommandType;
  issuedAt: string;
  expiresAt: string;
  nonce: string;
  /** 5.8.0: لأمر task-run وحده (داخل التوقيع) */
  taskId?: string;
  action?: TaskRunAction;
}

/** نتيجة أمر كما تُحفظ في سجل الجهاز المنفِّذ */
export interface CommandLogEntry {
  id: string;
  type: CommandType | string;
  from: string;
  fromName?: string;
  at: string;
  ok: boolean;
  messageAr: string;
}

/**
 * Hint بالعربي: مفتاح الأوامر من مفتاح المعرفة (32 بايت).
 */
export function deriveCommandKey(kk: Buffer): Buffer {
  if (!Buffer.isBuffer(kk) || kk.length !== 32) throw new Error('الأوامر بين الأجهزة تحتاج مفتاح المعرفة.');
  return Buffer.from(crypto.hkdfSync('sha256', kk, Buffer.alloc(0), CK_INFO, 32));
}

function commandsDir(syncRoot: string, deviceId: string): string {
  return path.join(syncRoot, 'commands', toSafeFileName(deviceId, 'device'));
}

/**
 * Hint بالعربي: دالة إرسال أمر موقّع ومختوم إلى جهاز آخر. المخرجات: الأمر.
 */
export function sendDeviceCommand(syncRoot: string, signer: DeviceSigner, ck: Buffer, to: string, type: CommandType, now: number = Date.now(), task?: { taskId: string; action: TaskRunAction }): DeviceCommand {
  if (!COMMAND_TYPES.includes(type)) throw new Error('أمر غير معروف.');
  if (type === 'task-run' && (!task || !TASK_ID.test(task.taskId) || (task.action !== 'run' && task.action !== 'stop'))) throw new Error('أمر المهمة بلا مهمة صالحة.');
  if (to === signer.deviceId) throw new Error('هذا هو الجهاز نفسه: استعمل الزر هنا مباشرة.');
  const cmd: DeviceCommand = {
    id: `CMD-${crypto.randomBytes(8).toString('hex')}`,
    from: signer.deviceId,
    to,
    type,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + COMMAND_TTL_MS).toISOString(),
    nonce: crypto.randomBytes(16).toString('hex'),
    ...(type === 'task-run' && task ? { taskId: task.taskId, action: task.action } : {}),
  };
  const signature = signer.sign(cmd);
  const sealed = sealWithKey(JSON.stringify({ cmd, signature }), ck);
  const dir = commandsDir(syncRoot, to);
  fs.mkdirSync(dir, { recursive: true });
  writeFileAtomic(path.join(dir, `${cmd.id}.json`), JSON.stringify({ format: FORMAT, version: 1, sealed }));
  return cmd;
}

/** سبب رفض أمر (للسجل والاختبارات) */
export type RejectReason = 'unreadable' | 'bad-signature' | 'untrusted' | 'wrong-target' | 'expired' | 'future' | 'replay' | 'unknown-type';

/** الرموز التي رآها هذا الجهاز (تُحفظ حتى تنتهي صلاحية أوامرها) */
function readSeen(file: string, now: number): Record<string, number> {
  const seen = readJsonFileSafe<Record<string, number>>(file, {});
  for (const [k, until] of Object.entries(seen)) if (typeof until !== 'number' || until < now) delete seen[k];
  return seen;
}

/**
 * Hint بالعربي: دالة فحص أمر واحد بلا تنفيذ. المخرجات: الأمر الصالح، أو سبب الرفض.
 */
export function checkCommandFile(raw: unknown, ck: Buffer | null, myId: string, trust: TrustRecord[], seen: Record<string, number>, now: number): { ok: true; cmd: DeviceCommand } | { ok: false; reason: RejectReason; cmd?: DeviceCommand } {
  let cmd: DeviceCommand;
  let signature: string;
  try {
    const f = raw as { format?: string; sealed?: SealedData };
    if (!ck || !f || f.format !== FORMAT || !f.sealed) return { ok: false, reason: 'unreadable' };
    const inner = JSON.parse(openWithKey(f.sealed, ck).toString('utf-8')) as { cmd: DeviceCommand; signature: string };
    cmd = inner.cmd;
    signature = inner.signature;
    if (!cmd || typeof cmd.from !== 'string' || typeof signature !== 'string') return { ok: false, reason: 'unreadable' };
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
  const sender = activeTrustFor(trust, cmd.from);
  if (!sender) return { ok: false, reason: 'untrusted', cmd };
  if (!verifySignature(cmd, signature, sender.publicKey)) return { ok: false, reason: 'bad-signature', cmd };
  if (cmd.to !== myId) return { ok: false, reason: 'wrong-target', cmd };
  const issued = Date.parse(cmd.issuedAt);
  const expires = Date.parse(cmd.expiresAt);
  if (!Number.isFinite(issued) || !Number.isFinite(expires) || expires - issued > COMMAND_TTL_MS || now > expires) return { ok: false, reason: 'expired', cmd };
  if (issued - now > FUTURE_SKEW_MS) return { ok: false, reason: 'future', cmd };
  if (typeof cmd.nonce !== 'string' || !/^[a-f0-9]{32}$/.test(cmd.nonce) || seen[cmd.nonce]) return { ok: false, reason: 'replay', cmd };
  if (!COMMAND_TYPES.includes(cmd.type)) return { ok: false, reason: 'unknown-type', cmd };
  if (cmd.type === 'task-run' && (typeof cmd.taskId !== 'string' || !TASK_ID.test(cmd.taskId) || (cmd.action !== 'run' && cmd.action !== 'stop'))) return { ok: false, reason: 'unknown-type', cmd };
  return { ok: true, cmd };
}

const REASON_AR: Record<RejectReason, string> = {
  unreadable: 'لا يُفك (ليس بمفتاحك)',
  'bad-signature': 'توقيع غير صحيح',
  untrusted: 'من جهاز غير معتمد',
  'wrong-target': 'موجّه لجهاز آخر',
  expired: 'انتهت صلاحيته (5 دقائق)',
  future: 'وقته في المستقبل',
  replay: 'مكرر (نُفّذ من قبل)',
  'unknown-type': 'نوع غير معروف',
};

/**
 * Hint بالعربي: دالة معالجة أوامر هذا الجهاز: تفحص كل ملف، وتنفّذ الصالح بـ handlers، وتحذف كل ملف عالجته،
 *               وتحفظ الرموز والسجل (آخر 20) في stateDir (data/devices). المخرجات: سجلات هذه الجولة.
 */
export async function processDeviceCommands(
  syncRoot: string,
  myId: string,
  ck: Buffer | null,
  trust: TrustRecord[],
  stateDir: string,
  handlers: Record<CommandType, (cmd: DeviceCommand) => Promise<{ ok: boolean; messageAr: string }>>,
  now: number = Date.now(),
  /** 5.8.2: أمر صحيح التوقيع من جهاز معتمد وصل بعد صلاحيته: لا يُنفَّذ، ويُبلَّغ به */
  onExpired?: (cmd: DeviceCommand) => void
): Promise<CommandLogEntry[]> {
  const dir = commandsDir(syncRoot, myId);
  if (!fs.existsSync(dir) || !ck) return [];
  const seenFile = path.join(stateDir, 'command-nonces.json');
  const seen = readSeen(seenFile, now);
  const done: CommandLogEntry[] = [];
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    const file = path.join(dir, name);
    const checked = checkCommandFile(readJsonFileSafe<unknown>(file, null), ck, myId, trust, seen, now);
    const fromName = checked.cmd ? activeTrustFor(trust, checked.cmd.from)?.deviceName : undefined;
    if (!checked.ok) {
      // غير المفكوك قد يكون من مفتاح لم يصل بعد (تغيير كلمة المرور): يبقى يوماً ثم يُحذف
      const age = now - (fs.statSync(file).mtimeMs || now);
      if (checked.reason !== 'unreadable' || age > 24 * 3600 * 1000) removePathSync(file, { force: true });
      if (checked.reason !== 'unreadable') {
        done.push({ id: checked.cmd?.id ?? name, type: checked.cmd?.type ?? '?', from: checked.cmd?.from ?? '?', fromName, at: new Date(now).toISOString(), ok: false, messageAr: `🛡️ رُفض: ${REASON_AR[checked.reason]}` });
      }
      if (checked.reason === 'expired' && checked.cmd && onExpired) {
        try {
          onExpired(checked.cmd);
        } catch {
          // البلاغ إعلامي: لا يوقف بقية الأوامر
        }
      }
      continue;
    }
    seen[checked.cmd.nonce] = Date.parse(checked.cmd.expiresAt) + FUTURE_SKEW_MS;
    writeFileAtomic(seenFile, JSON.stringify(seen));
    removePathSync(file, { force: true });
    let result: { ok: boolean; messageAr: string };
    try {
      result = await handlers[checked.cmd.type](checked.cmd);
    } catch (err) {
      result = { ok: false, messageAr: `❌ ${err instanceof Error ? err.message : String(err)}` };
    }
    done.push({ id: checked.cmd.id, type: checked.cmd.type, from: checked.cmd.from, fromName, at: new Date(now).toISOString(), ok: result.ok, messageAr: result.messageAr.slice(0, 300) });
  }
  if (done.length) {
    const logFile = path.join(stateDir, 'command-log.json');
    const log = [...done.reverse(), ...readJsonFileSafe<CommandLogEntry[]>(logFile, [])].slice(0, 20);
    fs.mkdirSync(stateDir, { recursive: true });
    writeFileAtomic(logFile, JSON.stringify(log, null, 2));
  }
  return done;
}

/**
 * Hint بالعربي: سجل الأوامر المنفّذة على هذا الجهاز (الأحدث أولاً).
 */
export function readCommandLog(stateDir: string): CommandLogEntry[] {
  const log = readJsonFileSafe<CommandLogEntry[]>(path.join(stateDir, 'command-log.json'), []);
  return Array.isArray(log) ? log.slice(0, 20) : [];
}
