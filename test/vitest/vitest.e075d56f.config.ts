// Targeted lane for card e075d56f (gateway shutdown hang fix). Not wired into the
// project matrix; HR5 targeted-tests-only lane. Reuses the repo's shared config and
// standard resolve config so @openclaw/* workspace sources behave like every other lane.
import { defineConfig } from "vitest/config";
import { repoRoot, sharedVitestConfig } from "./vitest.shared.config.ts";
import { createVitestResolveConfig } from "./vitest.resolve.ts";

const shared = sharedVitestConfig;

export default defineConfig({
  ...shared,
  resolve: {
    ...(shared.resolve ?? {}),
    ...createVitestResolveConfig(repoRoot),
  },
  plugins: (shared.plugins ?? []).filter((plugin) => {
    const name = (plugin as { name?: string } | null)?.name ?? "";
    // The project-cache and reporter plugins assume the full project matrix.
    return !name.includes("cache") && !name.includes("redacting");
  }),
  test: {
    ...shared.test,
    environment: "node",
    include: [
      "src/plugins/plugin-db-connection-guard.test.ts",
      "src/gateway/server-close-force-exit.test.ts",
      // NOTE: server-close.supervisor-failure.test.ts (real-timer exitAfterClose:true) is
      // intentionally NOT in this lane: it needs the host secrets broker and fails at
      // startup here for unrelated reasons. The arming-decision tests + worker-liveness
      // proof below cover the r1 MEDIUM regression instead.
    ],
    testTimeout: 30_000,
  },
});
