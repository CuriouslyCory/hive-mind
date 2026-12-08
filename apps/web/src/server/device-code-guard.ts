import type { BetterAuthOptions } from "better-auth";
import { APIError } from "better-auth/api";
import type { DBAdapter, Where } from "better-auth/types";

export function guardDeviceCodeDecisions(
  createAdapter: (options: BetterAuthOptions) => DBAdapter<BetterAuthOptions>,
): (options: BetterAuthOptions) => DBAdapter<BetterAuthOptions> {
  return (options) => {
    const adapter = createAdapter(options);

    function idClause(where: Where[]): Where[] {
      const byId = where.filter((clause) => clause.field === "id");
      if (byId.length !== 1 || where.some((clause) => clause.connector === "OR")) {
        throw new Error("Unexpected device code update.");
      }
      return byId;
    }

    async function guardedUpdate<T>(
      where: Where[],
      guard: Where[],
      update: Record<string, unknown>,
    ) {
      const byId = idClause(where);
      const changed = await adapter.updateMany({
        model: "deviceCode",
        where: [...where, ...guard],
        update,
      });
      if (changed !== 1) return null;
      return adapter.findOne<T>({ model: "deviceCode", where: byId });
    }

    return {
      ...adapter,

      incrementOne: async <T>(
        data: Parameters<DBAdapter["incrementOne"]>[0],
      ): Promise<T | null> => {
        const isBinding =
          data.model === "deviceCode" &&
          Object.keys(data.increment).length === 0 &&
          Object.keys(data.set ?? {}).join() === "userId";
        if (!isBinding) return adapter.incrementOne<T>(data);
        const userId: unknown = data.set?.userId;
        const bound = await guardedUpdate<T>(data.where, [], { userId });
        if (bound) return bound;
        const current = await adapter.findOne<T & { userId?: unknown }>({
          model: "deviceCode",
          where: idClause(data.where),
        });
        return typeof userId === "string" && current?.userId === userId ? current : null;
      },

      update: async <T>(data: Parameters<DBAdapter["update"]>[0]): Promise<T | null> => {
        if (data.model !== "deviceCode" || !("status" in data.update)) {
          return adapter.update<T>(data);
        }
        const userId: unknown = data.update.userId;
        if (typeof userId !== "string") throw new Error("Unexpected device code update.");
        const decided = await guardedUpdate<T>(
          data.where,
          [
            { field: "status", value: "pending" },
            { field: "userId", value: userId },
            { field: "expiresAt", operator: "gt", value: new Date() },
          ],
          data.update,
        );
        if (!decided) {
          throw new APIError("BAD_REQUEST", {
            error: "invalid_request",
            error_description: "Device code already processed",
          });
        }
        return decided;
      },
    };
  };
}
