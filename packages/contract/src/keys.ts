import { z } from "zod";
import {
  idSchema,
  nameSchema,
  pageSchema,
  paginationInputShape,
  timestampSchema,
} from "./common.ts";

export const MAX_KEY_NAME_LENGTH = 120;

export const MIN_KEY_EXPIRES_IN_DAYS = 1;
export const MAX_KEY_EXPIRES_IN_DAYS = 365;

export const keyNameSchema = nameSchema(MAX_KEY_NAME_LENGTH);

export const projectKeySchema = z.strictObject({
  id: idSchema,
  organizationId: idSchema,
  projectId: idSchema,
  name: keyNameSchema,
  createdAt: timestampSchema,
  expiresAt: timestampSchema.nullable(),
});

export type ProjectKey = z.infer<typeof projectKeySchema>;

export const listProjectKeysInputSchema = z.strictObject({
  id: idSchema,
  ...paginationInputShape,
});

export type ListProjectKeysInput = z.input<typeof listProjectKeysInputSchema>;

export const projectKeyPageSchema = pageSchema(projectKeySchema);

export type ProjectKeyPage = z.infer<typeof projectKeyPageSchema>;

export const createProjectKeyInputSchema = z.strictObject({
  id: idSchema,
  name: keyNameSchema,
  expiresInDays: z.int().min(MIN_KEY_EXPIRES_IN_DAYS).max(MAX_KEY_EXPIRES_IN_DAYS).optional(),
});

export type CreateProjectKeyInput = z.input<typeof createProjectKeyInputSchema>;

export const createProjectKeyOutputSchema = z.strictObject({
  projectKey: projectKeySchema,
  secret: z
    .string()
    .min(16)
    .max(512)
    .regex(/^[\x21-\x7e]+$/, "Must be printable ASCII without spaces."),
});

export type CreateProjectKeyOutput = z.infer<typeof createProjectKeyOutputSchema>;

export const revokeProjectKeyInputSchema = z.strictObject({
  id: idSchema,
  keyId: idSchema,
});

export type RevokeProjectKeyInput = z.input<typeof revokeProjectKeyInputSchema>;

export const revokeProjectKeyOutputSchema = z.strictObject({
  id: idSchema,
  projectId: idSchema,
  revoked: z.literal(true),
});

export type RevokeProjectKeyOutput = z.infer<typeof revokeProjectKeyOutputSchema>;
