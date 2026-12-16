const ignorePattern = (line: string) => line.trim().replace(/^\//, "");

/**
 * Appends the patterns `existing` lacks, treating `x` and `/x` as the same; skips comments and
 * blank lines. A `!` exception is appended again when a pattern before it was appended, because a
 * later line overrides an earlier one.
 */
export function appendGitignoreLines(existing: string, lines: readonly string[]): string {
  const present = new Set(existing.split(/\r?\n/).map(ignorePattern));
  const missing: string[] = [];
  for (const line of lines) {
    const pattern = ignorePattern(line);
    if (pattern.length === 0 || pattern.startsWith("#")) continue;
    const overridden = pattern.startsWith("!") && missing.length > 0;
    if (present.has(pattern) && !overridden) continue;
    if (missing.some((appended) => ignorePattern(appended) === pattern)) continue;
    present.add(pattern);
    missing.push(line.trim());
  }
  if (missing.length === 0) return existing;
  const separator = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
  return `${existing}${separator}${missing.join("\n")}\n`;
}
