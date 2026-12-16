import { timestampSchema } from "@hivemind/contract";
import type { CommandDefinition } from "../command.ts";
import { usageError } from "../errors.ts";
import { PROJECT_OPTION, projectOf, requireUuid, stringOption } from "./coordination.ts";

function rate(value: string, flag: string) {
  if (!/^\d+(?:\.\d+)?$/.test(value) || Number(value) > 1_000_000)
    throw usageError(`--${flag} must be a USD amount between 0 and 1000000.`);
  return Number(value);
}

export const usage: CommandDefinition = {
  name: "usage",
  summary: "Estimate Project token overhead and review coordination signals",
  description:
    "Counts emitted context and submitted report text. These estimates exclude model reasoning and repeated context. Use both rates for estimated USD cost. Signals do not establish token savings.",
  options: {
    project: PROJECT_OPTION,
    session: {
      type: "string",
      valueName: "id",
      description: "Only this Session (default all, ignoring HIVEMIND_SESSION)",
    },
    since: { type: "string", description: "Inclusive ISO timestamp with time zone" },
    until: { type: "string", description: "Exclusive ISO timestamp with time zone" },
    "input-rate": { type: "string", description: "USD per million context tokens" },
    "output-rate": { type: "string", description: "USD per million report tokens" },
  },
  examples: [
    "hivemind usage",
    "hivemind usage --since 2026-12-01T00:00:00Z --input-rate 2 --output-rate 10 --json",
  ],
  async run(context) {
    const sessionId = stringOption(context, "session");
    if (sessionId !== undefined) requireUuid(sessionId, "--session");
    const since = stringOption(context, "since");
    const until = stringOption(context, "until");
    for (const value of [since, until]) {
      if (value !== undefined && !timestampSchema.safeParse(value).success)
        throw usageError("Use ISO timestamps with a time zone for --since and --until.");
    }
    if (since && until && Date.parse(since) >= Date.parse(until))
      throw usageError("--since must precede --until.");
    const input = stringOption(context, "input-rate");
    const output = stringOption(context, "output-rate");
    if ((input === undefined) !== (output === undefined))
      throw usageError("Supply --input-rate and --output-rate together.");
    const rates =
      input !== undefined && output !== undefined
        ? { input: rate(input, "input-rate"), output: rate(output, "output-rate") }
        : null;
    const id = await projectOf(context);
    const report = await (await context.api()).usageReport({ id, sessionId, since, until });
    const totals = {
      measurements: 0,
      contextTokens: 0,
      reportTokens: 0,
      overlaps: 0,
      heldSteps: 0,
      handoffs: 0,
      reportedConflictsAvoided: 0,
      reportedDuplicatesAvoided: 0,
      reportedExplorationsAvoided: 0,
    };
    for (const row of report.rows) {
      for (const key of Object.keys(totals) as (keyof typeof totals)[]) totals[key] += row[key];
    }
    const estimatedCostUsd = rates
      ? (totals.contextTokens * rates.input + totals.reportTokens * rates.output) / 1_000_000
      : null;
    const estimatedTokens = totals.contextTokens + totals.reportTokens;
    const human = [
      `Project ${id} · ${totals.measurements} measurements`,
      `Estimated tokens  ${estimatedTokens} total  ${totals.contextTokens} context  ${totals.reportTokens} reports`,
      ...(estimatedCostUsd === null ? [] : [`Estimated cost  $${estimatedCostUsd.toFixed(6)} USD`]),
      "",
      ...report.rows.map(
        (row) =>
          `${row.source} (${row.encoding})  ${row.measurements} calls  ${row.contextTokens} context  ${row.reportTokens} reports`,
      ),
      ...(report.rows.length ? [] : ["No measurements recorded for this selection."]),
      "",
      `Shown  ${totals.overlaps} overlaps  ${totals.heldSteps} steps held by others  ${totals.handoffs} handoffs`,
      `Reported avoided  ${totals.reportedConflictsAvoided} conflicts  ${totals.reportedDuplicatesAvoided} duplicate efforts  ${totals.reportedExplorationsAvoided} code explorations`,
      "Estimates cover recorded text only. Signals cannot establish token savings.",
    ];
    return {
      data: {
        ...report,
        sessionId: sessionId ?? null,
        since: since ?? null,
        until: until ?? null,
        totals,
        estimatedTokens,
        ratesUsdPerMillion: rates,
        estimatedCostUsd,
      },
      human,
    };
  },
};
