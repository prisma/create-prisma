import { expect, test } from "bun:test";

import { appendGitignoreLines } from "../src/utils/gitignore";

test.each([
  ["an empty file", "", ["/.alchemy"], "/.alchemy\n"],
  ["a file without a final newline", "dist", ["/.alchemy"], "dist\n/.alchemy\n"],
  ["x where /x is present", "/node_modules\n", ["node_modules"], "/node_modules\n"],
  ["/x where x is present", ".alchemy\n", ["/.alchemy"], ".alchemy\n"],
  ["comments and blank lines", "dist\n", ["# build", "", ".next"], "dist\n.next\n"],
  ["a line twice", "", [".env", ".env"], ".env\n"],
  [
    "an exception before a newly appended exclusion",
    "!.yarn/patches\n",
    [".yarn/*", "!.yarn/patches"],
    "!.yarn/patches\n.yarn/*\n!.yarn/patches\n",
  ],
  [
    "an exception with nothing appended before it",
    "!.env.example\n",
    ["!.env.example"],
    "!.env.example\n",
  ],
] as const)("appendGitignoreLines handles %s", (_case, existing, lines, expected) => {
  expect(appendGitignoreLines(existing, lines)).toBe(expected);
});
