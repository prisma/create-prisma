import { Effect } from "effect";

import { CreateFailure } from "../create-outcome";

/** Shows a prompt, or fails when stdin is not a terminal, where nobody could answer it. */
export const askQuestion = Effect.fn("Prompts.ask")(function* <A>(ask: () => Promise<A>) {
  if (process.stdin.isTTY !== true) {
    return yield* new CreateFailure({
      stage: "collect_context",
      reason: "no_terminal",
      message:
        "create-prisma has questions to ask, but stdin is not a terminal, so nobody can answer them. Pass --yes to accept the defaults. With npm, put options after `--`: `npm create prisma@latest -- my-app --yes`.",
    });
  }
  return yield* Effect.tryPromise(ask);
});
