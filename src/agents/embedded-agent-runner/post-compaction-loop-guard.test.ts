import { describe, expect, it } from "vitest";
import { createPostCompactionLoopGuard } from "./post-compaction-loop-guard.js";
const call = (toolName: string, argsHash: string, resultHash: string) => ({ toolName, argsHash, resultHash });
describe("post-compaction loop guard", () => {
  it("aborts on three identical post-compaction outcomes", () => {
    const guard = createPostCompactionLoopGuard();
    guard.armPostCompaction();
    guard.observe(call("read", "/x", "same"));
    guard.observe(call("read", "/x", "same"));
    expect(guard.observe(call("read", "/x", "same"))).toMatchObject({ shouldAbort: true, detector: "compaction_loop_persisted", count: 3 });
  });
  it("allows progress and remains dormant before arming", () => {
    const guard = createPostCompactionLoopGuard();
    expect(guard.observe(call("read", "/x", "same"))).toEqual({ shouldAbort: false });
    guard.armPostCompaction();
    guard.observe(call("read", "/x", "one"));
    guard.observe(call("read", "/x", "two"));
    expect(guard.observe(call("read", "/x", "three"))).toEqual({ shouldAbort: false });
  });
});
