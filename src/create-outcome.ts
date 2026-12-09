import { Schema } from "effect";

import { ChildProcessFailureSchema } from "./utils/child-process-failure";

export const CreateFailureStageSchema = Schema.Literals([
  "validate_input",
  "collect_context",
  "scaffold_template",
  "initialize_prisma",
  "configure_project",
  "install_dependencies",
  "initialize_agent_skills",
  "emit_contract",
  "plan_migration",
  "initialize_git",
  "authenticate",
  "select_workspace",
  "check_project_name",
  "build",
  "composer_deploy",
  "create_project",
  "provision_database",
  "migrate_database",
  "set_environment",
  "service_deploy",
  "unknown",
]);
export type CreateFailureStage = typeof CreateFailureStageSchema.Type;

export const CreateFailureReasonSchema = Schema.Literals([
  "invalid_input",
  "unsupported_node_version",
  "unsupported_package_manager_version",
  "package_manager_not_found",
  "package_manager_check_failed",
  "invalid_project_name",
  "target_path_not_directory",
  "target_directory_not_empty",
  "target_has_migrations",
  "unsupported_configuration",
  "template_scaffold_failed",
  "prisma_init_failed",
  "project_configuration_failed",
  "dependency_install_failed",
  "agent_skills_init_failed",
  "contract_emit_failed",
  "migration_plan_failed",
  "git_initialization_failed",
  "prisma_auth_command_failed",
  "not_authenticated",
  "authentication_failed",
  "workspace_missing",
  "workspace_mismatch",
  "workspace_selection_failed",
  "project_lookup_failed",
  "project_name_collision",
  "build_failed",
  "composer_deploy_failed",
  "project_create_failed",
  "database_provision_failed",
  "database_migration_failed",
  "environment_set_failed",
  "service_deploy_failed",
  "unexpected_error",
]);
export type CreateFailureReason = typeof CreateFailureReasonSchema.Type;

// What a non-empty target directory already holds, so the rejection can name the right next step.
export const CreateTargetDirectoryKindSchema = Schema.Literals([
  "existing_app",
  "prisma_project",
  "other",
]);
export type CreateTargetDirectoryKind = typeof CreateTargetDirectoryKindSchema.Type;

export const CreateCancellationStageSchema = Schema.Literals([
  "project_name",
  "directory_conflict",
  "template",
  "database_provider",
  "authoring_style",
  "package_manager",
  "agent_skills",
  "deployment_intent",
  "authenticate",
  "select_workspace",
  "initialize_prisma",
]);
export type CreateCancellationStage = typeof CreateCancellationStageSchema.Type;

export class CreateCancellationError extends Schema.TaggedError<CreateCancellationError>()(
  "CreateCancellationError",
  {
    stage: CreateCancellationStageSchema,
    message: Schema.optionalKey(Schema.String),
  },
) {
  constructor(options: { stage: CreateCancellationStage; message?: string }) {
    super({ message: "Operation cancelled.", ...options });
  }
}

export class CreateFailure extends Schema.TaggedError<CreateFailure>()("CreateFailure", {
  stage: CreateFailureStageSchema,
  reason: CreateFailureReasonSchema,
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
  errorReported: Schema.optionalKey(Schema.Boolean),
  targetDirectoryKind: Schema.optionalKey(CreateTargetDirectoryKindSchema),
}) {}

const STRUCTURED_ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]*(\.[A-Z0-9_]+)+$/;

export function isStructuredErrorCode(value: unknown): value is string {
  return typeof value === "string" && STRUCTURED_ERROR_CODE_PATTERN.test(value);
}

export class PrismaCliCommandError extends Schema.TaggedError<PrismaCliCommandError>()(
  "PrismaCliCommandError",
  {
    message: Schema.String,
    command: Schema.optionalKey(Schema.String),
    code: Schema.optionalKey(Schema.String),
    // The delegated tool's own failure code.
    causeCode: Schema.optionalKey(Schema.String),
    stderr: Schema.optionalKey(Schema.String),
    exitCode: Schema.optionalKey(Schema.Number),
    childProcessFailure: Schema.optional(ChildProcessFailureSchema),
  },
) {
  readonly prismaCliCommand = this.command;
  readonly prismaCliErrorCode = this.code;
  readonly prismaCliCauseCode = this.causeCode;
}

export function isCreateFailure(error: unknown): error is CreateFailure {
  return error instanceof CreateFailure;
}

export function toCreateFailure(options: {
  stage: CreateFailureStage;
  reason: CreateFailureReason;
  message: string;
  cause?: unknown;
  errorReported?: boolean;
}): CreateFailure {
  return new CreateFailure(options);
}
