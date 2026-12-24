import { Effect, FileSystem } from "effect";
import path from "node:path";

import { renderTemplateTextEffect, resolveTemplatesDirEffect } from "../../templates/shared";
import type { AgentSkillTarget } from "../../types";

const AGENT_RULES =
  /<!-- BEGIN:prisma-agent-rules -->(?:(?!<!-- BEGIN:prisma-agent-rules -->)[^])*?<!-- END:prisma-agent-rules -->/;
const AGENT_RULES_WITH_BLANK_LINES = new RegExp(`[\\r\\n]*${AGENT_RULES.source}[\\r\\n]*`);
const AGENTS_IMPORT = /(?:^|\s)@(?:\.\/)?AGENTS\.md(?![\w/-])/;
const MARKDOWN_CODE = /```[^]*?```|`[^`\n]*`/g;

const CLAUDE_IMPORT_WARNING =
  "CLAUDE.md does not import AGENTS.md, so Claude Code does not load the Prisma guidance in it. Add the line @AGENTS.md to CLAUDE.md.";

const getSkillsFolder = (skillAgents: readonly AgentSkillTarget[]) =>
  `.${skillAgents.includes("agents") ? "agents" : skillAgents[0]}/skills`;

export function replaceAgentRules(text: string, block: string): string {
  if (AGENT_RULES.test(text)) return text.replace(AGENT_RULES, () => block);
  if (text.length === 0) return `${block}\n`;
  return `${text}${text.endsWith("\n") ? "" : "\n"}\n${block}\n`;
}

function removeAgentRules(text: string): string {
  const match = AGENT_RULES_WITH_BLANK_LINES.exec(text);
  if (!match) return text;
  const before = text.slice(0, match.index);
  const after = text.slice(match.index + match[0].length);
  if (after.length > 0) return before.length > 0 ? `${before}\n\n${after}` : after;
  return before.length > 0 ? `${before}\n` : "";
}

const removeInstalledAgentRules = Effect.fn("PrismaSetup.removeAgentRules")(function* (
  agentsPath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(agentsPath))) return;
  const existing = yield* fs.readFileString(agentsPath);
  const remaining = removeAgentRules(existing);
  if (remaining === existing) return;
  if (remaining.length === 0) yield* fs.remove(agentsPath);
  else yield* fs.writeFileString(agentsPath, remaining);
});

const ensureClaudeImport = Effect.fn("PrismaSetup.ensureClaudeImport")(function* (
  projectDir: string,
  agentsPath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const claudePath = path.join(projectDir, "CLAUDE.md");
  if (!(yield* fs.exists(claudePath))) {
    yield* fs.writeFileString(claudePath, "@AGENTS.md\n");
    return [];
  }
  const isSameFile = (yield* fs.realPath(claudePath)) === (yield* fs.realPath(agentsPath));
  const claude = (yield* fs.readFileString(claudePath)).replace(MARKDOWN_CODE, "");
  return isSameFile || AGENTS_IMPORT.test(claude) ? [] : [CLAUDE_IMPORT_WARNING];
});

/** Leads coding agents to the installed skills. Returns warnings for the user. */
export const writeAgentInstructions = Effect.fn("PrismaSetup.writeAgentInstructions")(function* (
  projectDir: string,
  skillAgents: readonly AgentSkillTarget[],
) {
  const fs = yield* FileSystem.FileSystem;
  const agentsPath = path.join(projectDir, "AGENTS.md");
  if (skillAgents.length === 0) {
    yield* removeInstalledAgentRules(agentsPath);
    return [];
  }
  const templateRoot = yield* resolveTemplatesDirEffect("templates/create/_agents");
  const rendered = yield* renderTemplateTextEffect(path.join(templateRoot, "AGENTS.md.hbs"), {
    skillsFolder: getSkillsFolder(skillAgents),
  });
  const existing = (yield* fs.exists(agentsPath)) ? yield* fs.readFileString(agentsPath) : "";
  yield* fs.writeFileString(agentsPath, replaceAgentRules(existing, rendered.trimEnd()));
  return skillAgents.includes("claude") ? yield* ensureClaudeImport(projectDir, agentsPath) : [];
});
