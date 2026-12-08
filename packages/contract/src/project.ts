import { z } from "zod";
import {
  idSchema,
  nameSchema,
  pageSchema,
  paginationInputShape,
  timestampSchema,
} from "./common.ts";

export const MAX_PROJECT_NAME_LENGTH = 120;
export const MAX_PROJECT_SLUG_LENGTH = 63;
export const MAX_REPO_URL_LENGTH = 2048;

export const projectNameSchema = nameSchema(MAX_PROJECT_NAME_LENGTH);

export const projectSlugSchema = z
  .string()
  .min(1)
  .max(MAX_PROJECT_SLUG_LENGTH)
  .regex(
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/,
    "Use lowercase letters, digits and hyphens, without a leading or trailing hyphen.",
  );

const URL_SCHEMES = new Set(["https:", "http:", "ssh:", "git:"]);

const SCP_LIKE = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:(?!\/\/)\S+$/;

export function isRepoUrl(value: string): boolean {
  if (/[\s\p{Cc}]/u.test(value)) return false;
  if (SCP_LIKE.test(value)) return true;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (!URL_SCHEMES.has(url.protocol) || url.hostname === "") return false;
  if (url.password !== "") return false;
  if (url.username !== "" && url.protocol !== "ssh:") return false;
  return true;
}

export const repoUrlSchema = z
  .string()
  .min(1)
  .max(MAX_REPO_URL_LENGTH)
  .refine(isRepoUrl, "Use an https, http, ssh or git URL, or user@host:path, without credentials.");

export const projectSchema = z.strictObject({
  id: idSchema,
  organizationId: idSchema,
  slug: projectSlugSchema,
  name: projectNameSchema,
  repoUrl: repoUrlSchema.nullable(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export type Project = z.infer<typeof projectSchema>;

export const createProjectInputSchema = z.strictObject({
  organizationId: idSchema,
  name: projectNameSchema,
  slug: projectSlugSchema,
  repoUrl: repoUrlSchema.optional(),
});

export type CreateProjectInput = z.input<typeof createProjectInputSchema>;

export const createProjectOutputSchema = z.strictObject({
  project: projectSchema,
  created: z.boolean(),
});

export type CreateProjectOutput = z.infer<typeof createProjectOutputSchema>;

export const listProjectsInputSchema = z.strictObject({
  organizationId: idSchema.optional(),
  ...paginationInputShape,
});

export type ListProjectsInput = z.input<typeof listProjectsInputSchema>;

export const projectPageSchema = pageSchema(projectSchema);

export type ProjectPage = z.infer<typeof projectPageSchema>;

export const getProjectInputSchema = z.strictObject({
  id: idSchema,
});

export type GetProjectInput = z.input<typeof getProjectInputSchema>;
