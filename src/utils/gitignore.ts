const ignorePattern = (line: string) => line.trim().replace(/^\//, "");

/** Appends the patterns `existing` lacks, treating `x` and `/x` as the same; skips comments and blank lines. */
export function appendGitignoreLines(existing: string, lines: readonly string[]): string {
  const present = new Set(existing.split(/\r?\n/).map(ignorePattern));
  const missing: string[] = [];
  for (const line of lines) {
    const pattern = ignorePattern(line);
    if (pattern.length === 0 || pattern.startsWith("#") || present.has(pattern)) continue;
    present.add(pattern);
    missing.push(line.trim());
  }
  if (missing.length === 0) return existing;
  const separator = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
  return `${existing}${separator}${missing.join("\n")}\n`;
}
