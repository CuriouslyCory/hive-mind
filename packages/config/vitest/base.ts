import { defineProject, mergeConfig, type UserWorkspaceConfig } from "vitest/config";

export const baseConfig = defineProject({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    restoreMocks: true,
    unstubEnvs: true,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});

export function defineProjectConfig(overrides: UserWorkspaceConfig): UserWorkspaceConfig {
  return mergeConfig(baseConfig, defineProject(overrides));
}
