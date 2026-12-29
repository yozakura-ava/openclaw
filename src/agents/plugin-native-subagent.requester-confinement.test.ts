import { createHash } from "node:crypto";
import { stableStringify } from "@openclaw/normalization-core";
import { describe, expect, it, vi } from "vitest";
import { setRuntimeConfigSnapshot } from "../config/config.js";
import type { GatewayRequestContext } from "../gateway/server-methods/types.js";
import { withPluginRuntimeGatewayRequestScope } from "../plugins/runtime/gateway-request-scope.js";
import { withOpenClawTestState } from "../test-utils/openclaw-test-state.js";
import { createRequestNativeSubagentRuntime } from "./plugin-native-subagent.js";
import { saveSubagentRegistryToSqlite } from "./subagents/registry/subagent-registry-state.fixture.test-support.js";
import type { SubagentRunRecord } from "./subagents/registry/subagent-registry.types.js";
import { createSpawnOperatorSource } from "./subagents/spawn/subagent-spawn.production-boundary.test-support.js";
import { markCollectorReaderTool } from "./subagents/swarm/swarm-collector-capability.js";

vi.mock("./agent-tools.async.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./agent-tools.async.js")>()),
  createOpenClawCodingToolsInternalAsync: async () => [
    { name: "sessions_spawn", execute: vi.fn() },
    markCollectorReaderTool({
      name: "agents_wait",
      label: "Wait for agents",
      description: "Wait for collected agent runs.",
      execute: vi.fn(),
      parameters: { type: "object", properties: {} },
    }),
  ],
}));

describe("native subagent requester confinement", () => {
  it("rejects a spawn replay whose completion belongs to a different requester session", async () => {
    await withOpenClawTestState(
      { scenario: "minimal", env: { OPENCLAW_TEST_READ_SUBAGENT_RUNS_FROM_SQLITE: "1" } },
      async () => {
        const pluginId = "test-plugin";
        const sessionId = "admitted-session";
        const sessionKey = "agent:main:main";
        const runId = "replayed";
        const params = { requestId: "request-1", task: "private task" };
        const projectedArgs = {
          task: params.task,
          taskName: undefined,
          label: undefined,
          model: undefined,
          thinking: undefined,
          fastMode: undefined,
          context: undefined,
          runTimeoutSeconds: undefined,
          outputSchema: undefined,
          runtime: "subagent",
          mode: "run",
          collect: true,
        };
        const replayKey = createHash("sha256")
          .update(JSON.stringify([pluginId, sessionId, "parent-run", params.requestId]))
          .digest("hex");
        const fingerprint = createHash("sha256")
          .update(stableStringify(projectedArgs))
          .digest("hex");
        const replay: SubagentRunRecord = {
          runId,
          childSessionKey: "agent:main:subagent:replayed",
          childAgentId: "main",
          requesterAgentId: "main",
          requesterSessionKey: sessionKey,
          requesterDisplayKey: "main",
          completionRequesterSessionId: "different-session",
          completionRequesterLifecycleRevision: "revision",
          task: params.task,
          cleanup: "keep",
          createdAt: 1,
          execution: { status: "terminal", endedAt: 2 },
          completion: { required: false, resultText: "secret" },
          delivery: { status: "not_required" },
          collect: true,
          swarmLaunchReplayKey: replayKey,
          swarmLaunchRequestFingerprint: fingerprint,
          swarmRequesterSessionKey: sessionKey,
          swarmLaunchPending: false,
        };
        saveSubagentRegistryToSqlite(new Map([[runId, replay]]));

        const source = createSpawnOperatorSource();
        const cfg = { tools: { swarm: { enabled: true } } };
        setRuntimeConfigSnapshot(cfg);
        try {
          await withPluginRuntimeGatewayRequestScope(
            {
              resolveGatewayContext: () => ({}) as GatewayRequestContext,
              isWebchatConnect: () => false,
            },
            async () => {
              const runtime = createRequestNativeSubagentRuntime(
                {
                  options: {
                    config: cfg,
                    agentId: "main",
                    sessionKey,
                    sessionId,
                    runId: "parent-run",
                    runtimeToolAllowlist: ["sessions_spawn"],
                    inheritRuntimeToolAllowlist: true,
                  },
                  operatorAuthority: source.authority,
                  assertCurrent: source.authority.signal?.throwIfAborted
                    ? () => source.authority.signal?.throwIfAborted()
                    : () => {},
                  prepareSpawn: async () => ({}) as never,
                },
                { pluginId, assertCurrent: () => {} },
              );
              await expect(runtime.spawn(params)).rejects.toThrow(
                "Native subagent replay does not match the admitted request.",
              );
            },
          );
        } finally {
          source.closeRequest();
          source.revoke();
        }
      },
    );
  });
});
