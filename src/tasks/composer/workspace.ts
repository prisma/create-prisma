import { Schema } from "effect";

import type { PrismaWorkspace } from "../../result";

export const PrismaCliWorkspaceSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

export const toPrismaWorkspace = (
  workspace: typeof PrismaCliWorkspaceSchema.Type,
): PrismaWorkspace => ({ id: workspace.id, name: workspace.name ?? null });

export const getWorkspaceLabel = (workspace: PrismaWorkspace) => workspace.name ?? workspace.id;
