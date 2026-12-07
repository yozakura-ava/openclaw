import { createSubsystemLogger } from "../../logging/subsystem.js";

const log = createSubsystemLogger("agents/post-compaction-guard");
const WINDOW = 3;
type Observation = { toolName: string; argsHash: string; resultHash: string };
export type PostCompactionLoopVerdict =
  | { shouldAbort: false }
  | { shouldAbort: true; detector: "compaction_loop_persisted"; count: number; toolName: string; message: string };

export function createPostCompactionLoopGuard(options?: { enabled?: boolean }) {
  const enabled = options?.enabled ?? true;
  let armed = false;
  let history: Observation[] = [];
  const armPostCompaction = () => { armed = enabled; history = []; };
  const observe = (call: Observation): PostCompactionLoopVerdict => {
    if (!armed || !enabled) return { shouldAbort: false };
    history.push(call);
    if (history.length > WINDOW) history.shift();
    const matches = history.filter((entry) => entry.toolName === call.toolName && entry.argsHash === call.argsHash && entry.resultHash === call.resultHash);
    if (matches.length >= WINDOW) {
      const message = `CRITICAL: tool ${call.toolName} repeated ${matches.length} times with identical arguments and identical results after compaction.`;
      log.error(message);
      return { shouldAbort: true, detector: "compaction_loop_persisted", count: matches.length, toolName: call.toolName, message };
    }
    return { shouldAbort: false };
  };
  return { armPostCompaction, observe };
}
