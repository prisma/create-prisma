import { Effect, FileSystem } from "effect";
import path from "node:path";

import { appendGitignoreLines } from "../../utils/gitignore";

export const ensureGitignoreEntry = Effect.fn("PrismaSetup.ensureGitignoreEntry")(function* (
  projectDir: string,
  entry: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const gitignorePath = path.join(projectDir, ".gitignore");
  const existing = (yield* fs.exists(gitignorePath)) ? yield* fs.readFileString(gitignorePath) : "";
  const updated = appendGitignoreLines(existing, [entry]);
  if (updated !== existing) yield* fs.writeFileString(gitignorePath, updated);
});

export const ensureMongoEnvironment = Effect.fn("PrismaSetup.ensureMongoEnvironment")(function* (
  projectDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const envPath = path.join(projectDir, ".env");
  if (!(yield* fs.exists(envPath))) {
    yield* fs.writeFileString(
      envPath,
      'DATABASE_URL="mongodb://localhost:27017/mydb?replicaSet=rs0&directConnection=true"\n',
    );
  }
  yield* ensureGitignoreEntry(projectDir, ".env");
});

export const ensureComposerTypeScriptOptions = Effect.fn(
  "PrismaSetup.ensureComposerTypeScriptOptions",
)(function* (projectDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const tsconfigPath = path.join(projectDir, "tsconfig.json");
  const tsconfig = yield* fs.readFileString(tsconfigPath);
  const additions: string[] = [];
  if (!/"allowImportingTsExtensions"\s*:/.test(tsconfig)) {
    additions.push('    "allowImportingTsExtensions": true,');
  }
  if (!/"noEmit"\s*:/.test(tsconfig)) additions.push('    "noEmit": true,');
  if (additions.length === 0) return;

  const updated = tsconfig.replace(
    /"compilerOptions"\s*:\s*\{/,
    (match) => `${match}\n${additions.join("\n")}`,
  );
  if (updated === tsconfig) {
    return yield* Effect.fail(new Error("tsconfig.json is missing compilerOptions."));
  }
  yield* fs.writeFileString(tsconfigPath, updated);
});

const SAMPLE_MODELS_COMMENT =
  '// Sample models. To replace them, follow "Replace the sample models" in the project\'s README.md.';

export const labelSampleModels = Effect.fn("PrismaSetup.labelSampleModels")(function* (
  contractPath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const contract = yield* fs.readFileString(contractPath);
  const labeled = contract.replace(
    /^([ \t]*)(?:model\s+\w+\s*\{|const\s+\w+\s*=\s*model\()/m,
    (firstModel, indent: string) => `${indent}${SAMPLE_MODELS_COMMENT}\n${firstModel}`,
  );
  if (labeled === contract) {
    return yield* Effect.fail(new Error(`${contractPath} has no sample models.`));
  }
  yield* fs.writeFileString(contractPath, labeled);
});

export const setContractPostgresVersion = Effect.fn("PrismaSetup.setContractPostgresVersion")(
  function* (contractPath: string, version: number) {
    const fs = yield* FileSystem.FileSystem;
    const contract = yield* fs.readFileString(contractPath);
    const capabilitiesBlock = /^capabilities\s*\{[^}]*\}/m;
    const versionInclusion = /^([ \t]*\+)postgres\d+\b/m;
    const match = capabilitiesBlock.exec(contract);
    if (!match || !versionInclusion.test(match[0])) {
      return yield* Effect.fail(
        new Error(`${contractPath} has no PostgreSQL version in its capabilities block.`),
      );
    }
    const block = match[0].replace(versionInclusion, `$1postgres${version}`);
    const updated =
      contract.slice(0, match.index) + block + contract.slice(match.index + match[0].length);
    if (updated !== contract) yield* fs.writeFileString(contractPath, updated);
  },
);
