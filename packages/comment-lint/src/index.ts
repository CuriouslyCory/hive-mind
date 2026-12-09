export {
  type CommentCounts,
  compareCounts,
  parseBaseline,
  type RatchetChange,
  type RatchetResult,
  serializeBaseline,
} from "./ratchet.ts";
export {
  type CommentKind,
  findComments,
  isDirective,
  isScanned,
  type SourceComment,
} from "./scan.ts";
export { stripComments } from "./strip.ts";
