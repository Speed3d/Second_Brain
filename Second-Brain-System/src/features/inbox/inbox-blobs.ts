/**
 * ============================================================================
 * الملف: src/features/inbox/inbox-blobs.ts
 * القسم: Features -> Inbox (مرفقات الوارد والتسجيلات الصوتية، الإصدار 4.5.1 — docs/12 القسم 3.5)
 * Hint بالعربي: كل مرفق ملف ثابت مشفّر بمفتاح المهام (TK): data/tasks/blobs/AT-<hex16>.bin
 *               - الصيغة ثنائية مضغوطة (لا hex): «SBB1» + IV (12) + وسم المصادقة (16) + النص المشفّر (AES-256-GCM)،
 *                 ومعرّف المرفق «بيانات مصاحبة» (AAD): فلا يُبدَّل ملف بآخر تحت اسم غيره دون أن يُكتشف.
 *               - المرفق لا يتغيّر بعد كتابته، فالمزامنة تنقل بايتاته المشفّرة كما هي (task:blob/<id>): بلا فك تشفير
 *                 في كل دورة، والبصمة نفسها على الجهازين. والجهاز المستقبِل يتحقق أنه يُفتح قبل كتابته.
 *               - الحد: 25MB للمرفق (قرار القائد)، وتنبيه حين يكبر مجموعها.
 * ============================================================================
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ensureDirectoryExists, removePathSync, writeFileAtomic } from '../../shared/file-helpers.ts';
import { resolveTasksDir } from '../tasks/task-store.ts';

export const BLOB_ID = /^AT-[a-f0-9]{16}$/;
export const BLOB_FILE = /^AT-[a-f0-9]{16}\.bin$/;
/** قرار القائد: حتى 25MB للمرفق */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
/** تنبيه حين يتجاوز مجموع المرفقات هذا (النسخ الكاملة الأسبوعية في Drive تحمل نسخة منها، وآخر 10 تُبقى) */
export const ATTACHMENTS_WARN_BYTES = 200 * 1024 * 1024;

const MAGIC = Buffer.from('SBB1');
const HEADER = MAGIC.length + 12 + 16;

export function blobsDir(tasksDir: string = resolveTasksDir()): string {
  return path.join(tasksDir, 'blobs');
}

function fileFor(id: string, tasksDir: string): string {
  if (!BLOB_ID.test(id)) throw new Error('معرّف المرفق غير صالح.');
  return path.join(blobsDir(tasksDir), `${id}.bin`);
}

export function newBlobId(): string {
  return `AT-${crypto.randomBytes(8).toString('hex')}`;
}

/** ختم بايتات المرفق بمفتاح المهام، والمعرّف بيانات مصاحبة */
export function sealBlob(tk: Buffer, id: string, plain: Buffer): Buffer {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', tk, iv);
  cipher.setAAD(Buffer.from(id, 'utf8'));
  const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), enc]);
}

/** فك الختم، ويرمي إن لم يكن الملف لهذا المعرّف أو لهذا المفتاح أو عُدّل */
export function openBlob(tk: Buffer, id: string, sealed: Buffer): Buffer {
  if (sealed.length < HEADER || !sealed.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('ملف مرفق بصيغة غير معروفة.');
  const iv = sealed.subarray(MAGIC.length, MAGIC.length + 12);
  const tag = sealed.subarray(MAGIC.length + 12, HEADER);
  const decipher = crypto.createDecipheriv('aes-256-gcm', tk, iv);
  decipher.setAAD(Buffer.from(id, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(sealed.subarray(HEADER)), decipher.final()]);
}

/** كتابة مرفق جديد (يرفض ما فوق الحد). يُرجع معرّفه */
export function writeBlob(tk: Buffer, plain: Buffer, tasksDir: string = resolveTasksDir(), id: string = newBlobId()): string {
  if (!plain.length) throw new Error('المرفق فارغ.');
  if (plain.length > MAX_ATTACHMENT_BYTES) throw new Error('المرفق أكبر من 25MB.');
  const file = fileFor(id, tasksDir);
  ensureDirectoryExists(path.dirname(file));
  writeFileAtomic(file, sealBlob(tk, id, plain));
  return id;
}

/** كتابة بايتات مختومة وصلت بالمزامنة، بعد التحقق أنها تُفتح لهذا المعرّف */
export function writeSealedBlob(tk: Buffer, id: string, sealed: Buffer, tasksDir: string = resolveTasksDir()): void {
  if (sealed.length > MAX_ATTACHMENT_BYTES + HEADER + 64) throw new Error('مرفق في المزامنة أكبر من الحد.');
  openBlob(tk, id, sealed);
  const file = fileFor(id, tasksDir);
  ensureDirectoryExists(path.dirname(file));
  writeFileAtomic(file, sealed);
}

export function readBlob(tk: Buffer, id: string, tasksDir: string = resolveTasksDir()): Buffer {
  const file = fileFor(id, tasksDir);
  if (!fs.existsSync(file)) throw new Error('المرفق غير موجود على هذا الجهاز.');
  return openBlob(tk, id, fs.readFileSync(file));
}

export function removeBlob(id: string, tasksDir: string = resolveTasksDir()): boolean {
  const file = fileFor(id, tasksDir);
  if (!fs.existsSync(file)) return false;
  removePathSync(file, { force: true });
  return true;
}

export function listBlobFiles(tasksDir: string = resolveTasksDir()): Array<{ id: string; file: string; size: number }> {
  const dir = blobsDir(tasksDir);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((n) => BLOB_FILE.test(n))
    .map((n) => {
      const file = path.join(dir, n);
      return { id: n.slice(0, -'.bin'.length), file, size: fs.statSync(file).size };
    });
}
