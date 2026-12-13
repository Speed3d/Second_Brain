/**
 * ============================================================================
 * الملف: src/features/agent-bridge/bridge-store.ts
 * القسم: Features -> Agent Bridge (التخزين المشفّر، الإصدار 4.2.0)
 * Hint بالعربي: كل وكيل وخيط وإصدار ضوابط وجولة ملف مستقل مختوم بمفتاح الجسر (BK):
 *                 data/agent-bridge/{agents,threads,charters,messages}/<id>.enc.json
 *               BK = HKDF-SHA256(KK, 'second-brain/agent-bridge/v1'): مشتقّ من مفتاح المعرفة، فيعمل خادم MCP
 *               بالنسخة المحلية من KK والخزنة مقفلة، ويبقى الجسر مفصولاً تشفيرياً عن المعرفة.
 *               الملف لا يحمل إلا الصيغة والمحتوى المختوم، فلا يُقرأ منه نص ولا اسم وكيل بلا المفتاح.
 *               الجسر محلي في 4.2.0، ويتزامن بين الأجهزة منذ 4.11.0 (سجلات bridge:، بدمج تلقائي في bridge-merge.ts)،
 *               ويدخل النسخ الاحتياطية الكاملة مشفّراً.
 * ============================================================================
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SealedData } from '../../shared/types.ts';
import { openWithKey, sealWithKey } from '../../core/crypto-engine.ts';
import { loadSystemConfig } from '../../core/config-manager.ts';
import { ensureDirectoryExists, writeFileAtomic } from '../../shared/file-helpers.ts';
import {
  validateAgent,
  validateCharter,
  validateMessage,
  validateThread,
  validatePost,
  validateTask,
  validateTeam,
  type PostRecord,
  type TaskRecord,
  type TeamRecord,
  type AgentRecord,
  type CharterRecord,
  type MessageRecord,
  type ThreadRecord,
} from './bridge-types.ts';

const BK_INFO = Buffer.from('second-brain/agent-bridge/v1');
const FILE_FORMAT = 'second-brain-agent-bridge';

export type BridgeRecordKind = 'agent' | 'thread' | 'charter' | 'message' | 'post' | 'task' | 'team';
const SUBDIR: Record<BridgeRecordKind, string> = { agent: 'agents', thread: 'threads', charter: 'charters', message: 'messages', post: 'room-posts', task: 'tasks', team: 'teams' };

/** أسماء الملفات المسموحة (للسرد وللنسخ الاحتياطية) */
export const BRIDGE_FILE = /^(A-[a-z0-9][a-z0-9-]{1,39}|T-[a-f0-9]{12}|C-[a-f0-9]{12}-v[0-9]{1,4}|M-[a-f0-9]{16}|P-[a-f0-9]{16}|W-[a-f0-9]{12}|G-[A-Za-z0-9_-]{1,120})\.enc\.json$/;
const KIND_PREFIX: Record<BridgeRecordKind, string> = { agent: 'A-', thread: 'T-', charter: 'C-', message: 'M-', post: 'P-', task: 'W-', team: 'G-' };

type BridgeValue = AgentRecord | ThreadRecord | CharterRecord | MessageRecord | PostRecord | TaskRecord | TeamRecord;

interface BridgeFile {
  format: typeof FILE_FORMAT;
  version: 1;
  sealed: SealedData;
}

/** الجسر كله في الذاكرة */
export interface BridgeData {
  agents: Map<string, AgentRecord>;
  threads: Map<string, ThreadRecord>;
  charters: Map<string, CharterRecord>;
  messages: Map<string, MessageRecord>;
  /** 5.4.0: رسائل غرف المشاريع */
  posts: Map<string, PostRecord>;
  /** 5.5.0: المهام وفِرق المشاريع */
  tasks: Map<string, TaskRecord>;
  teams: Map<string, TeamRecord>;
  unreadable: number;
}

/**
 * Hint بالعربي: اشتقاق مفتاح الجسر من مفتاح المعرفة (32 بايت).
 */
export function deriveBridgeKey(kk: Buffer): Buffer {
  if (!Buffer.isBuffer(kk) || kk.length !== 32) throw new Error('جسر الوكلاء يحتاج مفتاح المعرفة.');
  return Buffer.from(crypto.hkdfSync('sha256', kk, Buffer.alloc(0), BK_INFO, 32));
}

/**
 * Hint بالعربي: مجلد الجسر على هذا الجهاز.
 */
export function resolveBridgeDir(): string {
  return path.join(loadSystemConfig().paths.rootDir, 'Second-Brain-System', 'data', 'agent-bridge');
}

function fileIdOf(kind: BridgeRecordKind, id: string): string {
  return kind === 'agent' ? `A-${id}` : kind === 'team' ? `G-${id}` : id;
}

function fileFor(dir: string, kind: BridgeRecordKind, id: string): string {
  const name = `${fileIdOf(kind, id)}.enc.json`;
  if (!BRIDGE_FILE.test(name) || !name.startsWith(KIND_PREFIX[kind])) throw new Error('معرّف سجل الجسر غير صالح.');
  return path.join(dir, SUBDIR[kind], name);
}

function validate(kind: BridgeRecordKind, value: unknown): BridgeValue {
  if (kind === 'agent') return validateAgent(value);
  if (kind === 'thread') return validateThread(value);
  if (kind === 'charter') return validateCharter(value);
  if (kind === 'post') return validatePost(value);
  if (kind === 'task') return validateTask(value);
  if (kind === 'team') return validateTeam(value);
  return validateMessage(value);
}

/**
 * Hint بالعربي: كتابة سجل بعد التحقق منه (كتابة ذرّية).
 */
export function writeBridgeRecord<T extends BridgeValue>(bk: Buffer, kind: BridgeRecordKind, value: T, dir: string = resolveBridgeDir()): T {
  const clean = validate(kind, value) as T;
  const file = fileFor(dir, kind, clean.id);
  ensureDirectoryExists(path.dirname(file));
  const content: BridgeFile = { format: FILE_FORMAT, version: 1, sealed: sealWithKey(JSON.stringify(clean), bk) };
  writeFileAtomic(file, JSON.stringify(content));
  return clean;
}

/**
 * Hint بالعربي: سرد ملفات الجسر كما هي على القرص (للقراءة وللنسخ الاحتياطية).
 */
export function listBridgeFiles(dir: string = resolveBridgeDir()): Array<{ kind: BridgeRecordKind; fileId: string; file: string }> {
  const out: Array<{ kind: BridgeRecordKind; fileId: string; file: string }> = [];
  for (const kind of ['agent', 'thread', 'charter', 'message', 'post', 'task', 'team'] as const) {
    const sub = path.join(dir, SUBDIR[kind]);
    if (!fs.existsSync(sub)) continue;
    for (const name of fs.readdirSync(sub)) {
      if (!BRIDGE_FILE.test(name) || !name.startsWith(KIND_PREFIX[kind])) continue;
      out.push({ kind, fileId: name.slice(0, -'.enc.json'.length), file: path.join(sub, name) });
    }
  }
  return out;
}

/**
 * Hint بالعربي: قراءة الجسر كله بمفتاحه. ملف لا يُفتح يُعدّ ولا يُسقط القراءة.
 */
export function readBridge(bk: Buffer, dir: string = resolveBridgeDir()): BridgeData {
  const data: BridgeData = { agents: new Map(), threads: new Map(), charters: new Map(), messages: new Map(), posts: new Map(), tasks: new Map(), teams: new Map(), unreadable: 0 };
  for (const f of listBridgeFiles(dir)) {
    try {
      const file = JSON.parse(fs.readFileSync(f.file, 'utf8')) as Partial<BridgeFile>;
      if (file.format !== FILE_FORMAT || file.version !== 1 || !file.sealed) throw new Error('صيغة غير معروفة');
      const value = validate(f.kind, JSON.parse(openWithKey(file.sealed, bk).toString('utf8')));
      if (fileIdOf(f.kind, value.id) !== f.fileId) throw new Error('اسم الملف لا يطابق المعرّف');
      if (f.kind === 'agent') data.agents.set(value.id, value as AgentRecord);
      else if (f.kind === 'thread') data.threads.set(value.id, value as ThreadRecord);
      else if (f.kind === 'charter') data.charters.set(value.id, value as CharterRecord);
      else if (f.kind === 'post') data.posts.set(value.id, value as PostRecord);
      else if (f.kind === 'task') data.tasks.set(value.id, value as TaskRecord);
      else if (f.kind === 'team') data.teams.set(value.id, value as TeamRecord);
      else data.messages.set(value.id, value as MessageRecord);
    } catch {
      data.unreadable += 1;
    }
  }
  return data;
}

// ===================== المزامنة (4.11.0، docs/12 القسم 3.3) =====================
// سجل المزامنة: bridge:<kind>/<id> ومحتواه JSON منطقي (لا الملف المختوم: الختم عشوائي، فالسجل نفسه
// على جهازين يعطي البصمة نفسها، ودفعة المزامنة مشفّرة أصلاً بمفتاح الخزنة). المعرّف للوكيل بلا بادئة A-.

/**
 * Hint بالعربي: التحقق من قيمة سجل جسر وصلت من جهاز آخر.
 */
export function validateBridgeValue(kind: BridgeRecordKind, value: unknown): BridgeValue {
  return validate(kind, value);
}

/**
 * Hint بالعربي: فتح ملف جسر مختوم إلى قيمته المنطقية (لجمع سجلات المزامنة). يرمي إن لم يُفتح.
 */
export function openBridgeFile(bk: Buffer, kind: BridgeRecordKind, raw: Buffer): BridgeValue {
  const file = JSON.parse(raw.toString('utf8')) as Partial<BridgeFile>;
  if (file.format !== FILE_FORMAT || file.version !== 1 || !file.sealed) throw new Error('صيغة ملف جسر غير معروفة.');
  return validate(kind, JSON.parse(openWithKey(file.sealed, bk).toString('utf8')));
}

/**
 * Hint بالعربي: حذف سجل جسر (حذف وصل من جهاز آخر). غيابه ليس خطأ.
 */
export function removeBridgeRecord(kind: BridgeRecordKind, id: string, dir: string = resolveBridgeDir()): void {
  const file = fileFor(dir, kind, id);
  if (fs.existsSync(file)) fs.rmSync(file, { force: true });
}
