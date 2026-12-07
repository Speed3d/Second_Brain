/**
 * ============================================================================
 * الملف: src/features/agent-bridge/ollama-launch.ts
 * القسم: Features -> Agent Bridge (وكيل Ollama المحلي، الإصدار 4.10.0 — docs/12 القسم 3.3)
 * Hint بالعربي: «ollama launch claude» يشغّل Claude Code نفسه على نموذج Ollama، فيقرأ ~/.claude.json وفيه
 *               second-brain بمعرّف Claude الحقيقي (claude-laptop). لو تُرك كذلك لتكلّم وكيل Ollama في الجسر
 *               باسم Claude. الحل (قرار القائد 2026-12-07): ملف MCP مستقل لكل وكيل من نوع «Claude Code على Ollama»
 *               فيه second-brain بمعرّفه وحده، وسطر تشغيل يمرّره بـ --strict-mcp-config (فلا يُحمَّل غيره).
 *               قيس قبل الكود: «ollama launch claude --config» لا يكتب إلا ~/.ollama/config.json (قائمة نماذجه)،
 *               ولا يمسّ إعدادات Claude Code.
 *               الملف في data/agent-launch/<id>.mcp.json (خارج Git، ولا سر فيه: مسار الخادم والمعرّف فقط).
 * ============================================================================
 */

import * as path from 'node:path';
import { loadSystemConfig } from '../../core/config-manager.ts';
import { ensureDirectoryExists, writeFileAtomic } from '../../shared/file-helpers.ts';
import { AGENT_ID, type AgentRecord } from './bridge-types.ts';

/** نموذج Ollama: حروف وأرقام ونقطة وشرطة ونقطتان وشرطة مائلة (مثل qwen3:4b أو library/qwen3:4b) */
const OLLAMA_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;

/** مجلد ملفات التشغيل (لكل جهاز، لا يُزامَن ولا يُنسخ) */
export function defaultLaunchDir(): string {
  return path.join(loadSystemConfig().paths.rootDir, 'Second-Brain-System', 'data', 'agent-launch');
}

/** مسار خادم الذاكرة المشتركة بشرطات أمامية (يعمل في PowerShell و Terminal) */
export function mcpServerPath(): string {
  return path.join(loadSystemConfig().paths.rootDir, 'Second-Brain-System', 'src', 'tools', 'mcp-memory-server.ts').replace(/\\/g, '/');
}

/**
 * Hint بالعربي: محتوى ملف MCP المستقل بصيغة --mcp-config: خادم second-brain وحده بمعرّف الوكيل.
 */
export function buildOllamaMcpConfig(agentId: string, serverPath: string = mcpServerPath()): string {
  if (!AGENT_ID.test(agentId)) throw new Error('معرّف الوكيل غير صالح.');
  return JSON.stringify({ mcpServers: { 'second-brain': { command: 'node', args: [serverPath, `--agent=${agentId}`] } } }, null, 2) + '\n';
}

/**
 * Hint بالعربي: سطر التشغيل. -- يمرّر ما بعده إلى Claude Code: ملف MCP الخاص وحده (--strict-mcp-config).
 *               النموذج من سجل الوكيل إن كان صالحاً، وإلا يسأل Ollama عنه عند التشغيل.
 */
export function buildOllamaLaunchCommand(configPath: string, model: string): string {
  const m = model.trim();
  const modelPart = m && OLLAMA_MODEL.test(m) ? ` -m ${m}` : '';
  return `ollama launch claude${modelPart} -- --strict-mcp-config --mcp-config "${configPath.replace(/\\/g, '/')}"`;
}

export interface OllamaLaunchInfo {
  configPath: string;
  command: string;
}

/**
 * Hint بالعربي: لوكيل «Claude Code على Ollama» فقط: يكتب ملفه المستقل (يُعاد كتابته عند كل حفظ) ويعيد السطر.
 *               لغيره null.
 */
export function writeOllamaLaunchConfig(agent: Pick<AgentRecord, 'id' | 'harness' | 'model'>, dir: string = defaultLaunchDir()): OllamaLaunchInfo | null {
  if (agent.harness !== 'claude-code-ollama') return null;
  const configPath = path.join(dir, `${agent.id}.mcp.json`);
  ensureDirectoryExists(dir);
  writeFileAtomic(configPath, buildOllamaMcpConfig(agent.id));
  return { configPath, command: buildOllamaLaunchCommand(configPath, agent.model) };
}

/**
 * Hint بالعربي: السطر للعرض بلا كتابة (الملف يُكتب عند الحفظ).
 */
export function ollamaLaunchInfo(agent: Pick<AgentRecord, 'id' | 'harness' | 'model'>, dir: string = defaultLaunchDir()): OllamaLaunchInfo | null {
  if (agent.harness !== 'claude-code-ollama') return null;
  const configPath = path.join(dir, `${agent.id}.mcp.json`);
  return { configPath, command: buildOllamaLaunchCommand(configPath, agent.model) };
}
