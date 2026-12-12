/**
 * ============================================================================
 * الملف: src/features/devices/device-trust.ts
 * القسم: Features -> Devices (قائمة الأجهزة الموثوقة، الإصدار 5.1.0 — قرار القائد 2026-12-12)
 * Hint بالعربي: جهاز موثوق = سجل فيه مفتاحه العام. يُكتب حين يضغط القائد «✅ اعتمد هذا الجهاز» بكلمة المرور الرئيسية
 *               على الجهاز نفسه، ويتزامن سجلاً من نوع device:trust/<id> داخل دفعات المزامنة المشفّرة بمفتاح البيانات،
 *               فلا يضيف جهاز نفسه دون كلمة المرور. ونسخته على كل جهاز نص في data/devices/trust/ (مفاتيح عامة فقط)،
 *               تُقرأ والخزنة مقفلة للتحقق من التواقيع.
 *               - المعرّف: <معرّف الجهاز>--<بصمة المفتاح>، فإعادة الاعتماد بمفتاح جديد سجل جديد، والقديم يُلغى.
 *               - الإلغاء (🚫) لا يُتراجع عنه: الدمج يأخذ أقدم وقت إلغاء (mergeTrust).
 * ============================================================================
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { readJsonFileSafe, removePathSync, writeFileAtomic } from '../../shared/file-helpers.ts';
import { publicKeyFingerprint } from './device-keys.ts';

/** سجل جهاز موثوق */
export interface TrustRecord {
  id: string;
  deviceId: string;
  deviceName: string;
  platform: string;
  /** SPKI DER بـ base64 (ECDSA P-256) */
  publicKey: string;
  keyFingerprint: string;
  approvedAt: string;
  revokedAt?: string;
  /** اسم الجهاز الذي أُلغي منه الاعتماد */
  revokedFrom?: string;
}

const ID = /^[A-Za-z0-9_-]{1,80}--[a-f0-9]{16}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

export function trustId(deviceId: string, fingerprint: string): string {
  return `${deviceId}--${fingerprint}`;
}

/**
 * Hint بالعربي: دالة التحقق من سجل جهاز موثوق (قادم من المزامنة أو من القرص). ترمي برسالة عربية.
 */
export function validateTrustValue(value: unknown): TrustRecord {
  const v = value as Partial<TrustRecord> | null;
  if (!v || typeof v !== 'object') throw new Error('سجل جهاز موثوق غير صالح.');
  const str = (x: unknown, max: number): string => (typeof x === 'string' && x.length <= max ? x : '');
  const rec: TrustRecord = {
    id: str(v.id, 120),
    deviceId: str(v.deviceId, 80),
    deviceName: str(v.deviceName, 120),
    platform: str(v.platform, 20),
    publicKey: str(v.publicKey, 400),
    keyFingerprint: str(v.keyFingerprint, 16),
    approvedAt: str(v.approvedAt, 40),
  };
  if (!ID.test(rec.id) || !/^[A-Za-z0-9_-]{1,80}$/.test(rec.deviceId) || !rec.deviceName || !ISO.test(rec.approvedAt)) throw new Error('سجل جهاز موثوق ناقص.');
  if (!/^[A-Za-z0-9+/=]{80,400}$/.test(rec.publicKey) || publicKeyFingerprint(rec.publicKey) !== rec.keyFingerprint) throw new Error('بصمة المفتاح لا تطابق المفتاح العام.');
  if (rec.id !== trustId(rec.deviceId, rec.keyFingerprint)) throw new Error('معرّف السجل لا يطابق الجهاز ومفتاحه.');
  if (v.revokedAt !== undefined) {
    if (typeof v.revokedAt !== 'string' || !ISO.test(v.revokedAt)) throw new Error('وقت الإلغاء غير صالح.');
    rec.revokedAt = v.revokedAt;
    if (typeof v.revokedFrom === 'string') rec.revokedFrom = v.revokedFrom.slice(0, 120);
  }
  return rec;
}

/**
 * Hint بالعربي: دمج نسختين من السجل نفسه (تعديلان على جهازين): المفتاح ثابت بالمعرّف، والإلغاء يبقى (الأقدم)،
 *               والاسم من الأحدث اعتماداً. حتمي ومتماثل. null إن اختلف المفتاح (لا يحدث إلا بعبث).
 */
export function mergeTrust(a: TrustRecord, b: TrustRecord): TrustRecord | null {
  if (a.id !== b.id || a.publicKey !== b.publicKey) return null;
  const first = a.approvedAt <= b.approvedAt ? a : b;
  const revoked = [a.revokedAt, b.revokedAt].filter((x): x is string => Boolean(x)).sort()[0];
  const out: TrustRecord = { ...first };
  delete out.revokedAt;
  delete out.revokedFrom;
  if (revoked) {
    out.revokedAt = revoked;
    const from = (a.revokedAt === revoked ? a.revokedFrom : undefined) ?? (b.revokedAt === revoked ? b.revokedFrom : undefined);
    if (from) out.revokedFrom = from;
  }
  return out;
}

export function trustDir(dataDir: string): string {
  return path.join(dataDir, 'devices', 'trust');
}

/**
 * Hint بالعربي: كل السجلات على هذا الجهاز (التالف يُتجاهل).
 */
export function listTrust(dir: string): TrustRecord[] {
  if (!fs.existsSync(dir)) return [];
  const out: TrustRecord[] = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const rec = validateTrustValue(readJsonFileSafe<unknown>(path.join(dir, name), null));
      if (`${rec.id}.json` === name) out.push(rec);
    } catch {
      // تالف: لا يُعتمد
    }
  }
  return out.sort((x, y) => x.approvedAt.localeCompare(y.approvedAt));
}

export function writeTrust(dir: string, rec: TrustRecord): TrustRecord {
  const v = validateTrustValue(rec);
  fs.mkdirSync(dir, { recursive: true });
  writeFileAtomic(path.join(dir, `${v.id}.json`), JSON.stringify(v, null, 2));
  return v;
}

export function removeTrust(dir: string, id: string): void {
  if (ID.test(id)) removePathSync(path.join(dir, `${id}.json`), { force: true });
}

/**
 * Hint بالعربي: السجل الفعّال لجهاز (غير ملغى)، الأحدث اعتماداً. null إن لم يُعتمد أو أُلغي.
 */
export function activeTrustFor(records: TrustRecord[], deviceId: string): TrustRecord | null {
  const active = records.filter((r) => r.deviceId === deviceId && !r.revokedAt);
  return active.length ? active[active.length - 1] : null;
}

/**
 * Hint بالعربي: هل هذا المفتاح العام لجهاز موثوق الآن؟
 */
export function isTrustedKey(records: TrustRecord[], deviceId: string, publicKey: string): boolean {
  return records.some((r) => r.deviceId === deviceId && r.publicKey === publicKey && !r.revokedAt);
}
