/**
 * ============================================================================
 * الملف: src/features/sync/auto-merge.ts
 * القسم: Features -> Sync (دمج تلقائي حتمي لسجلات يعدّلها كل جهاز وحده، الإصدار 5.6.3 — ISS-078)
 * Hint بالعربي: سجلان كانا يصنعان «تعارضاً» في كل مرة يعمل فيها جهازان معاً، مع أن الصحيح بيّن:
 *               - التنبيه المتكرر (task:alert/<id>): كل جهاز يزيد عدّاده. الدمج: الأحدث تحديثاً أساساً، والعدّاد الأكبر،
 *                 وتاريخ الإنشاء الأقدم.
 *               - حالة المصادقة الثنائية (secret:SB-SYSTEM-2FA): كل فتح للخزنة يحفظ «آخر رمز مستعمل». إن كان السر نفسه
 *                 والرموز الاحتياطية نفسها: آخر رمز = الأكبر، والرمز الاحتياطي المستعمل على أي جهاز يبقى مستعملاً.
 *                 سرّان مختلفان (إعادة تفعيل على جهاز) يبقيان تعارضاً عادياً ينتظر قرار القائد.
 *               دوال نقية: ترجع المدموج، أو null إن لم يجز الدمج (فيكمل مسار التعارض العادي).
 * ============================================================================
 */

import { validateAlert, type AlertRecord } from '../automation/alert-types.ts';

export const TWO_FACTOR_KEY = 'secret:SB-SYSTEM-2FA';

/** المفاتيح التي لها دمج تلقائي هنا */
export function hasAutoMerge(key: string): boolean {
  return key.startsWith('task:alert/') || key === TWO_FACTOR_KEY;
}

function laterIso(a: string, b: string): boolean {
  return Date.parse(a) >= Date.parse(b);
}

/**
 * Hint بالعربي: دمج نسختين من التنبيه نفسه. null إن اختلف المعرّف أو فشل التحقق.
 */
export function mergeAlertValues(a: unknown, b: unknown): AlertRecord | null {
  let x: AlertRecord;
  let y: AlertRecord;
  try {
    x = validateAlert(a);
    y = validateAlert(b);
  } catch {
    return null;
  }
  if (x.id !== y.id) return null;
  const [newer, older] = laterIso(x.updatedAt, y.updatedAt) ? [x, y] : [y, x];
  return {
    ...newer,
    count: Math.max(x.count, y.count),
    createdAt: laterIso(older.createdAt, newer.createdAt) ? newer.createdAt : older.createdAt,
  };
}

interface BackupCodeLike {
  salt: string;
  hash: string;
  usedAt: string | null;
}

interface TwoFactorLike {
  version: 1;
  secret: string;
  enabledAt: string;
  lastUsedStep: number;
  backupCodes: BackupCodeLike[];
}

function parseState(secretValue: unknown): TwoFactorLike | null {
  if (typeof secretValue !== 'string') return null;
  try {
    const st = JSON.parse(secretValue) as TwoFactorLike;
    if (!st || st.version !== 1 || typeof st.secret !== 'string' || !Array.isArray(st.backupCodes) || !Number.isFinite(st.lastUsedStep)) return null;
    return st;
  } catch {
    return null;
  }
}

function earliest(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(a) <= Date.parse(b) ? a : b;
}

/**
 * Hint بالعربي: دمج نسختين من عنصر المصادقة الثنائية (كائن العنصر كما في الخزنة). null إن اختلف السر أو الرموز الاحتياطية.
 */
export function mergeTwoFactorItems(a: unknown, b: unknown): Record<string, unknown> | null {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return null;
  const ia = a as Record<string, unknown>;
  const ib = b as Record<string, unknown>;
  const sa = parseState(ia.secretValue);
  const sb = parseState(ib.secretValue);
  if (!sa || !sb) return null;
  if (sa.secret !== sb.secret || sa.enabledAt !== sb.enabledAt) return null;
  const codesA = sa.backupCodes.map((c) => c.hash).join(',');
  const codesB = sb.backupCodes.map((c) => c.hash).join(',');
  if (codesA !== codesB) return null;
  const merged: TwoFactorLike = {
    ...sa,
    lastUsedStep: Math.max(sa.lastUsedStep, sb.lastUsedStep),
    backupCodes: sa.backupCodes.map((c, i) => ({ ...c, usedAt: earliest(c.usedAt, sb.backupCodes[i].usedAt) })),
  };
  const ua = typeof ia.updatedAt === 'string' ? ia.updatedAt : '';
  const ub = typeof ib.updatedAt === 'string' ? ib.updatedAt : '';
  const base = ua >= ub ? ia : ib;
  return { ...base, secretValue: JSON.stringify(merged) };
}

/**
 * Hint بالعربي: نقطة الدخول من الدمج: المحتوى المدموج (بايتات) أو null.
 */
export function autoMergeContent(key: string, local: Buffer, incoming: Buffer): Buffer | null {
  let la: unknown;
  let lb: unknown;
  try {
    la = JSON.parse(local.toString('utf8'));
    lb = JSON.parse(incoming.toString('utf8'));
  } catch {
    return null;
  }
  const merged = key === TWO_FACTOR_KEY ? mergeTwoFactorItems(la, lb) : key.startsWith('task:alert/') ? mergeAlertValues(la, lb) : null;
  return merged ? Buffer.from(JSON.stringify(merged), 'utf8') : null;
}
