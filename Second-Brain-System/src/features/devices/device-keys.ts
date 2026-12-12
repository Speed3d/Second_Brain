/**
 * ============================================================================
 * الملف: src/features/devices/device-keys.ts
 * القسم: Features -> Devices (مفتاح توقيع الجهاز، الإصدار 5.1.0 — docs/12 القسم 5.2)
 * Hint بالعربي: لكل جهاز مفتاح خاص (ECDSA P-256، لأن Android Keystore يدعمه في العتاد: قرار تقني من أجل المرحلة 7):
 *               - يُنشأ عند «✅ اعتمد هذا الجهاز» (بكلمة المرور الرئيسية)، ويُحفظ في مخزن مفاتيح النظام
 *                 (DPAPI أو Keychain، src/core/os-keystore.ts)، فلا يعمل إن نُسخ إلى جهاز آخر.
 *               - المفتاح العام يُنشر في قائمة الأجهزة الموثوقة (device-trust.ts).
 *               - التوقيع على JSON قانوني (المفاتيح مرتبة)، بصيغة IEEE P1363 (r||s) كما في WebAuthn و Android.
 *               - يُحفظ المفتاح في الذاكرة بعد أول قراءة (DPAPI يأخذ نحو نصف ثانية).
 * ============================================================================
 */

import * as crypto from 'node:crypto';
import { keystoreDelete, keystoreRead, keystoreSave } from '../../core/os-keystore.ts';

/** مفتاح هذا الجهاز جاهزاً للتوقيع */
export interface DeviceSigner {
  deviceId: string;
  publicKey: string;
  fingerprint: string;
  sign: (value: unknown) => string;
}

/**
 * Hint بالعربي: JSON قانوني: المفاتيح مرتبة في كل مستوى، فيوقّع الطرفان البايتات نفسها.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v === undefined ? null : v)).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

/**
 * Hint بالعربي: بصمة المفتاح العام (16 حرفاً من SHA-256)، تظهر للقائد وتميّز إعادة الاعتماد بمفتاح جديد.
 */
export function publicKeyFingerprint(publicKeyB64: string): string {
  return crypto.createHash('sha256').update(Buffer.from(publicKeyB64, 'base64')).digest('hex').slice(0, 16);
}

/**
 * Hint بالعربي: دالة التحقق من توقيع بمفتاح عام (SPKI DER بـ base64). لا ترمي: false لأي خطأ.
 */
export function verifySignature(value: unknown, signatureB64: string, publicKeyB64: string): boolean {
  try {
    const key = crypto.createPublicKey({ key: Buffer.from(publicKeyB64, 'base64'), format: 'der', type: 'spki' });
    return crypto.verify('sha256', Buffer.from(canonicalJson(value), 'utf-8'), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signatureB64, 'base64'));
  } catch {
    return false;
  }
}

const keyName = (deviceId: string): string => `device-signing-${deviceId.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 60)}`;
const cache = new Map<string, DeviceSigner>();

function signerFrom(deviceId: string, pkcs8: Buffer): DeviceSigner {
  const privateKey = crypto.createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
  const publicKey = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).toString('base64');
  return {
    deviceId,
    publicKey,
    fingerprint: publicKeyFingerprint(publicKey),
    sign: (value) => crypto.sign('sha256', Buffer.from(canonicalJson(value), 'utf-8'), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64'),
  };
}

/**
 * Hint بالعربي: دالة قراءة مفتاح هذا الجهاز (بلا إنشاء). null إن لم يُعتمد بعد أو تعذّر فكّه.
 *               keystoreDir: data/keystore.
 */
export function loadDeviceSigner(deviceId: string, keystoreDir: string): DeviceSigner | null {
  const cached = cache.get(`${keystoreDir}|${deviceId}`);
  if (cached) return cached;
  try {
    const raw = keystoreRead(keyName(deviceId), keystoreDir);
    if (!raw) return null;
    const signer = signerFrom(deviceId, raw);
    cache.set(`${keystoreDir}|${deviceId}`, signer);
    return signer;
  } catch {
    return null;
  }
}

/**
 * Hint بالعربي: دالة إنشاء مفتاح جديد لهذا الجهاز (يستبدل القديم إن وُجد) وحفظه في مخزن النظام.
 */
export function createDeviceSigner(deviceId: string, keystoreDir: string): DeviceSigner {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' });
  keystoreSave(keyName(deviceId), pkcs8, keystoreDir);
  const signer = signerFrom(deviceId, pkcs8);
  cache.set(`${keystoreDir}|${deviceId}`, signer);
  return signer;
}

/**
 * Hint بالعربي: دالة حذف مفتاح هذا الجهاز (للاختبارات، وعند إلغاء اعتماده هنا).
 */
export function deleteDeviceSigner(deviceId: string, keystoreDir: string): void {
  cache.delete(`${keystoreDir}|${deviceId}`);
  keystoreDelete(keyName(deviceId), keystoreDir);
}
