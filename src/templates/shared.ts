import { Effect, FileSystem } from "effect";
import Handlebars from "handlebars";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { applicationRuntime } from "../runtime";
import type { PackageManager } from "../types";
import { appendGitignoreLines } from "../utils/gitignore";
import {
  getLocalPackageBinaryCommand,
  getRuntimeScriptCommand,
  getRunScriptCommand,
} from "../utils/package-manager";

Handlebars.registerHelper("eq", (left: unknown, right: unknown) => left === right);
Handlebars.registerHelper(
  "runScriptCommand",
  (
    packageManager: PackageManager | undefined,
    scriptName: string,
    scriptArgs: string | Handlebars.HelperOptions,
  ) =>
    packageManager
      ? getRunScriptCommand(
          packageManager,
          scriptName,
          typeof scriptArgs === "string" ? scriptArgs : undefined,
        )
      : "",
);
const localCommand = (packageManager: PackageManager | undefined, binary: string, args: string) =>
  packageManager ? getLocalPackageBinaryCommand(packageManager, binary, args.split(" ")) : "";
Handlebars.registerHelper("localCommand", localCommand);
Handlebars.registerHelper(
  "prismaCommand",
  (packageManager: PackageManager | undefined, args: string) =>
    localCommand(packageManager, "prisma", args),
);
Handlebars.registerHelper(
  "runtimeScript",
  (
    packageManager: PackageManager | undefined,
    kind: "dev" | "build" | "start",
    sourceEntrypoint: string,
    builtEntrypoint: string | undefined,
    _options: Handlebars.HelperOptions,
  ) =>
    packageManager
      ? getRuntimeScriptCommand(packageManager, kind, { sourceEntrypoint, builtEntrypoint })
      : "",
);

export const findPackageRootEffect = Effect.fn("Templates.findPackageRoot")(function* (
  startDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  let currentDir = startDir;

  while (true) {
    if (yield* fs.exists(path.join(currentDir, "package.json"))) return currentDir;
    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      return yield* Effect.fail(new Error(`Unable to locate package root from: ${startDir}`));
    }
    currentDir = parentDir;
  }
});

export const resolveTemplatesDirEffect = Effect.fn("Templates.resolveDirectory")(function* (
  relativeTemplatesDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const currentFilePath = fileURLToPath(import.meta.url);
  const packageRoot = yield* findPackageRootEffect(path.dirname(currentFilePath));
  const templatePath = path.join(packageRoot, relativeTemplatesDir);
  if (!(yield* fs.exists(templatePath))) {
    return yield* Effect.fail(new Error(`Template directory not found at: ${templatePath}`));
  }
  return templatePath;
});

const ensureTrailingNewline = (content: string) =>
  content.endsWith("\n") ? content : `${content}\n`;
const stripHbsExtension = (filePath: string) =>
  filePath.endsWith(".hbs") ? filePath.slice(0, -4) : filePath;

// npm leaves every `.gitignore` out of a published package, so templates ship theirs as `gitignore`.
const templateOutputPath = (relativePath: string) => {
  const renderedPath = stripHbsExtension(relativePath);
  return path.basename(renderedPath) === "gitignore"
    ? path.join(path.dirname(renderedPath), ".gitignore")
    : renderedPath;
};

export const renderTemplateTextEffect = Effect.fn("Templates.renderText")(function* <TContext>(
  templateFilePath: string,
  context: TContext,
) {
  const fs = yield* FileSystem.FileSystem;
  const templateContent = yield* fs.readFileString(templateFilePath);
  return yield* Effect.try({
    try: () =>
      templateFilePath.endsWith(".hbs")
        ? Handlebars.compile<TContext>(templateContent, { noEscape: true, strict: true })(context)
        : templateContent,
    catch: (cause) => new Error(`Could not render ${templateFilePath}`, { cause }),
  });
});

const renderTemplateContentEffect = Effect.fn("Templates.renderContent")(function* <TContext>(
  templateFilePath: string,
  context: TContext,
) {
  const outputContent = yield* renderTemplateTextEffect(templateFilePath, context);
  if (templateFilePath.endsWith(".hbs") && outputContent.trim().length === 0) return undefined;
  return ensureTrailingNewline(outputContent);
});

export const renderTemplateFileEffect = Effect.fn("Templates.renderFile")(function* <
  TContext,
>(opts: { templateFilePath: string; outputPath: string; context: TContext }) {
  const fs = yield* FileSystem.FileSystem;
  const content = yield* renderTemplateContentEffect(opts.templateFilePath, opts.context);
  if (content === undefined) return;
  yield* fs.makeDirectory(path.dirname(opts.outputPath), { recursive: true });
  yield* fs.writeFileString(opts.outputPath, content);
});

const mergeTemplateGitignoreEffect = Effect.fn("Templates.mergeGitignore")(function* <
  TContext,
>(opts: { templateFilePath: string; outputPath: string; context: TContext }) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(opts.outputPath))) return yield* renderTemplateFileEffect(opts);
  const content = yield* renderTemplateContentEffect(opts.templateFilePath, opts.context);
  if (content === undefined) return;
  const existing = yield* fs.readFileString(opts.outputPath);
  const merged = appendGitignoreLines(existing, content.split(/\r?\n/));
  if (merged !== existing) yield* fs.writeFileString(opts.outputPath, merged);
});

export const renderTemplateTreeEffect = Effect.fn("Templates.renderTree")(function* <
  TContext,
>(opts: {
  templateRoot: string;
  outputDir: string;
  context: TContext;
  mapRelativeOutputPath?: (relativePath: string) => string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const entries = yield* fs.readDirectory(opts.templateRoot, { recursive: true });

  for (const relativePath of entries) {
    const templateFilePath = path.join(opts.templateRoot, relativePath);
    const info = yield* fs.stat(templateFilePath);
    if (info.type !== "File") continue;
    const renderedRelativePath = templateOutputPath(relativePath);
    const outputPath = path.join(
      opts.outputDir,
      opts.mapRelativeOutputPath?.(renderedRelativePath) ?? renderedRelativePath,
    );
    const render =
      path.basename(outputPath) === ".gitignore"
        ? mergeTemplateGitignoreEffect
        : renderTemplateFileEffect;
    yield* render({ templateFilePath, outputPath, context: opts.context });
  }
});

export function findPackageRoot(startDir: string): Promise<string> {
  return applicationRuntime.runPromise(findPackageRootEffect(startDir));
}

export function resolveTemplatesDir(relativeTemplatesDir: string): Promise<string> {
  return applicationRuntime.runPromise(resolveTemplatesDirEffect(relativeTemplatesDir));
}

export function renderTemplateFile<TContext>(opts: {
  templateFilePath: string;
  outputPath: string;
  context: TContext;
}): Promise<void> {
  return applicationRuntime.runPromise(renderTemplateFileEffect(opts));
}

export function renderTemplateTree<TContext>(opts: {
  templateRoot: string;
  outputDir: string;
  context: TContext;
}): Promise<void> {
  return applicationRuntime.runPromise(renderTemplateTreeEffect(opts));
}
