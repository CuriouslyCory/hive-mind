import { z } from "zod";
import { idSchema, pageSchema, paginationInputShape } from "./common.ts";

export const PROJECT_KEY_PERMISSIONS = [
  "project:read",
  "plan:read",
  "plan:write",
  "task:read",
  "task:write",
  "session:read",
  "session:write",
  "scope:read",
  "scope:write",
  "event:read",
  "adr:read",
  "adr:write",
  "scratchpad:read",
  "scratchpad:write",
] as const;

export type ProjectKeyPermission = (typeof PROJECT_KEY_PERMISSIONS)[number];

const permissionSchema = z
  .string()
  .max(64)
  .regex(/^[a-z][a-z-]*:[a-z][a-z-]*$/);

export const userSchema = z.strictObject({
  id: idSchema,
  name: z.string().max(256),
  email: z.string().min(1).max(320),
});

export type User = z.infer<typeof userSchema>;

export const organizationSchema = z.strictObject({
  id: idSchema,
  name: z.string().max(256),
  slug: z.string().max(256),
  role: z.string().min(1).max(64),
});

export type Organization = z.infer<typeof organizationSchema>;

export const userPrincipalSchema = z.strictObject({
  kind: z.literal("user"),
  user: userSchema,
  organizations: z.array(organizationSchema).optional(),
});

export type UserPrincipal = z.infer<typeof userPrincipalSchema>;

export const projectKeyPrincipalSchema = z.strictObject({
  kind: z.literal("projectKey"),
  keyId: idSchema,
  organizationId: idSchema,
  projectId: idSchema,
  permissions: z.array(permissionSchema).max(64),
});

export type ProjectKeyPrincipal = z.infer<typeof projectKeyPrincipalSchema>;

export const principalSchema = z.discriminatedUnion("kind", [
  userPrincipalSchema,
  projectKeyPrincipalSchema,
]);

export type Principal = z.infer<typeof principalSchema>;

export const meOutputSchema = principalSchema;

export type MeOutput = Principal;

export const listOrganizationsInputSchema = z.strictObject(paginationInputShape);

export type ListOrganizationsInput = z.input<typeof listOrganizationsInputSchema>;

export const organizationPageSchema = pageSchema(organizationSchema);

export type OrganizationPage = z.infer<typeof organizationPageSchema>;

export const ACTOR_KINDS = ["user", "project_key", "system"] as const;

export type ActorKind = (typeof ACTOR_KINDS)[number];

export const actorSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("user"), userId: idSchema }),
  z.strictObject({ kind: z.literal("project_key"), keyId: idSchema }),
  z.strictObject({ kind: z.literal("system") }),
]);

export type Actor = z.infer<typeof actorSchema>;
