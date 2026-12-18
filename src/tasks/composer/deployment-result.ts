import { Schema } from "effect";

export const ComposerDeployCommandResultSchema = Schema.Struct({
  app: Schema.Struct({ name: Schema.String }),
  nodes: Schema.Array(
    Schema.Struct({
      entities: Schema.Array(
        Schema.Struct({
          kind: Schema.String,
          id: Schema.String,
          url: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
  ),
});
export type ComposerDeployCommandResult = typeof ComposerDeployCommandResultSchema.Type;

export function parseComposerDeployResult(result: ComposerDeployCommandResult): {
  appName: string;
  appUrl?: string;
  serviceId?: string;
} {
  const computeService = result.nodes
    .flatMap((node) => node.entities)
    .find((entity) => entity.kind === "compute-service");
  return {
    appName: result.app.name,
    ...(computeService?.id ? { serviceId: computeService.id } : {}),
    ...(computeService?.url ? { appUrl: computeService.url.replace(/\/$/, "") } : {}),
  };
}
