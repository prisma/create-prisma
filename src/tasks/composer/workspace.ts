import { Schema } from "effect";

import type { PrismaWorkspace } from "../../result";
import { nullWhenAbsent } from "../prisma-cli";

export const PrismaCliWorkspaceSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.NullOr(Schema.String).pipe(nullWhenAbsent),
});

export const getWorkspaceLabel = (workspace: PrismaWorkspace) => workspace.name ?? workspace.id;
