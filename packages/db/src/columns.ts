import { customType, timestamp, uuid } from "drizzle-orm/pg-core";

export const id = () => uuid().primaryKey().defaultRandom();

export const timestamptz = () => timestamp({ withTimezone: true, mode: "date" });

export const createdAt = () => timestamptz().notNull().defaultNow();

export const updatedAt = () =>
  timestamptz()
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

export const xid8 = customType<{ data: string; driverData: string }>({
  dataType: () => "xid8",
});

export const bigserialString = customType<{
  data: string;
  driverData: string;
  notNull: true;
  default: true;
}>({
  dataType: () => "bigserial",
});
