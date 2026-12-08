export const INSTALL_COMMAND =
  "curl -fsSL https://github.com/CuriouslyCory/hive-mind/releases/latest/download/install.sh | sh";

export type TerminalLine =
  | { kind: "comment"; text: string }
  | { kind: "blank" }
  | {
      kind: "command";
      text: string;
      continuation?: string;
      note?: string;
    };

const TASK_ID = "7a2e3d4c-5b6a-4f90-8b1c-2d3e4f5a6b7c";

export const TYPICAL_RUN: readonly TerminalLine[] = [
  { kind: "comment", text: "# one Session per agent run" },
  {
    kind: "command",
    text: 'export HIVEMIND_SESSION="$(hivemind session start \\',
    continuation: "--agent claude-code --intent 'Fix parser error positions')\"",
  },
  { kind: "command", text: "hivemind status" },
  { kind: "blank" },
  { kind: "comment", text: "# say where you will work, see who else is there" },
  { kind: "command", text: "hivemind scope add 'packages/parser/**'" },
  { kind: "command", text: "hivemind scope check" },
  { kind: "blank" },
  { kind: "comment", text: "# hold the Task, keep the lease alive, hand it back" },
  { kind: "command", text: `hivemind task claim ${TASK_ID}` },
  { kind: "command", text: `hivemind task start ${TASK_ID}` },
  { kind: "command", text: "hivemind session heartbeat", note: "# every 60 seconds" },
  {
    kind: "command",
    text: "hivemind plan log PLAN-3 --message 'Error positions now count code points.'",
  },
  { kind: "command", text: `hivemind task done ${TASK_ID}` },
  { kind: "blank" },
  {
    kind: "command",
    text: "hivemind session end --summary 'Fixed error positions. PLAN-3 has one open Task.'",
  },
  { kind: "command", text: "unset HIVEMIND_SESSION" },
];

export function fullCommand(line: Extract<TerminalLine, { kind: "command" }>): string {
  if (!line.continuation) return line.text;
  return `${line.text.replace(/\s*\\$/, "")} ${line.continuation}`;
}
