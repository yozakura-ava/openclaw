import crypto from "node:crypto";
import { formatErrorMessage as formatToolErrorMessage } from "@openclaw/normalization-core/error-coercion";
import { computeBackoffSchedule, sleepWithAbort } from "@openclaw/retry";
import type { InboundEventKind } from "../../channels/inbound-event/kind.js";
import { getRuntimeConfig } from "../../config/config.js";
import { resolveSessionStorePathCore } from "../../config/sessions/paths.js";
import { matchesSessionGeneration } from "../../config/sessions/session-delivery-generation.types.js";
import { readSessionEntryReadOnlyInWorker } from "../../config/sessions/session-entry-read-runtime.js";
import {
  composePreparedOnlySessionSource,
  composeSessionSourceAssertion,
  type SessionSourceAssertion,
} from "../../config/sessions/session-source-authority.js";
import {
  captureSessionTranscriptStorageEnvironment,
  captureSessionTranscriptTargetBinding,
  sameSessionTranscriptStorageEnvironment,
} from "../../config/sessions/transcript-target-binding.js";
import { runWithoutOwnedSessionTranscriptWrites } from "../../config/sessions/transcript-write-context-store.js";
import {
  clearAgentRunContext,
  getAgentRunLifecycleGeneration,
  registerAgentRunContext,
} from "../../infra/agent-run-registry.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { captureGatewayContextResolver } from "../../plugins/runtime/gateway-context-binding.js";
import { getPluginRuntimeGatewayRequestScope } from "../../plugins/runtime/gateway-request-scope.js";
import { normalizeMainKey } from "../../routing/session-key.js";
import type { InputProvenance } from "../../sessions/input-provenance.js";
import {
  captureSessionControllerSettlement,
  captureSessionTarget,
} from "../../sessions/session-controller.lifecycle.js";
import { parseCronRunScopeSuffix } from "../../sessions/session-key-utils.js";
import { runOutsideAsyncWorkScope } from "../../shared/async-work-scope.js";
import { runInDetachedAsyncContext } from "../../shared/detached-async-context.js";
import { monotonicNow } from "../../shared/monotonic-time.js";
import { captureOpenClawStateWorkerContext } from "../../state/openclaw-state-worker-context.js";
import type { DeliveryContext } from "../../utils/delivery-context.types.js";
import { INTERNAL_MESSAGE_CHANNEL } from "../../utils/message-channel-constants.js";
import { normalizeMessageChannel } from "../../utils/message-channel-core.js";
import type { RequiredCompletionTerminalResult } from "../completion-result.js";
import type { AgentGeneratedAttachment } from "../generated-attachments.js";
import {
  clearGeneratedMediaTaskActivity,
  createMediaGenerationOperation,
  findMediaGenerationOperation,
  isMediaGenerationOperationCurrent,
  registerGeneratedMediaTaskActivity,
  updateMediaGenerationOperation,
} from "../media-generation-activity.js";
import { MEDIA_GENERATION_DELIVERING_COMPLETION_PROGRESS } from "../media-generation-task-status-shared.js";
import {
  IMAGE_GENERATION_TASK_KIND,
  MUSIC_GENERATION_TASK_KIND,
  VIDEO_GENERATION_TASK_KIND,
} from "../media-generation-task-status.js";
import { tryResolveSubagentRequesterAgentId } from "../subagents/announce/subagent-announce-delivery.runtime.js";
import { resolveAnnounceOrigin } from "../subagents/announce/subagent-announce-origin.js";
import { resolveRequesterStoreKey } from "../subagents/announce/subagent-requester-store-key.js";
import { getGatewayToolCallerIdentity } from "./gateway-caller-context.js";
import {
  hasMediaGenerationCustodyObligation,
  retainBlockedMediaCompletion,
  wakeMediaGenerationTaskCompletion,
  type MediaGenerationCompletionWakeOutcome,
  type MediaGenerationTaskHandle,
} from "./media-generate-background-completion.js";
export type { MediaGenerationTaskHandle } from "./media-generate-background-completion.js";

const log = createSubsystemLogger("agents/tools/media-generate-background-shared");
const MEDIA_GENERATION_TASK_KEEPALIVE_INTERVAL_MS = 60_000;
const MEDIA_GENERATION_COMPLETION_HANDOFF_RETRY_DELAYS_MS = [250, 500, 1_000, 2_000] as const;
const MEDIA_GENERATION_COMPLETION_HANDOFF_TIMEOUT_MS = 120_000;
// d12bf24b: hard bounds so no completion wake can retry forever. The queue-owned
// branch below is exempt from the handoff deadline, so a deterministically
// rejected handoff (e.g. cron run completion handoffs are reserved for
// server-owned callers) previously looped every ~2s for hours. Both branches now
// stop after a bounded attempt count and a bounded observation window.
// Module-internal on purpose (knip unused-export ratchet is hard-zero; these are
// only read here as the defaults below — boundsOverride is the test seam).
const MEDIA_GENERATION_COMPLETION_HANDOFF_MAX_ATTEMPTS = 12;
const MEDIA_GENERATION_COMPLETION_HANDOFF_QUEUED_TIMEOUT_MS = 300_000;

export type MediaGenerateBackgroundScheduler = (work: () => Promise<void>) => void;

function shouldDetachMediaGenerationTask(sessionKey: string | undefined): boolean {
  const normalizedSessionKey = sessionKey?.trim();
  return Boolean(normalizedSessionKey && !parseCronRunScopeSuffix(normalizedSessionKey).runId);
}

export type MediaGenerationExecutionResult = {
  count: number;
  wakeResult: string;
  attachments?: AgentGeneratedAttachment[];
  mediaUrls?: string[];
};

type CreateMediaGenerationTaskRunParams = {
  sessionKey?: string;
  requesterRunSessionKey?: string;
  requesterAgentId?: string;
  requesterOrigin?: DeliveryContext;
  inputProvenance?: InputProvenance;
  inboundEventKind?: InboundEventKind;
  prompt: string;
  providerId?: string;
  deliveryMode?: "review";
  assertCurrent?: () => void;
};

type RecordMediaGenerationTaskProgressParams = {
  handle: MediaGenerationTaskHandle | null;
  progressSummary: string;
  provider?: string;
  model?: string;
  usedFallback?: boolean;
};

type CompleteMediaGenerationTaskRunParams = {
  handle: MediaGenerationTaskHandle | null;
  count: number;
  terminalResult?: RequiredCompletionTerminalResult;
};

type FailMediaGenerationTaskRunParams = {
  handle: MediaGenerationTaskHandle | null;
};

type WakeMediaGenerationTaskCompletionParams = Omit<
  Parameters<typeof wakeMediaGenerationTaskCompletion>[0],
  "eventSource" | "announceType" | "toolName" | "completionLabel"
>;

export async function wakeMediaGenerationTaskCompletionWithRetry(params: {
  handle: MediaGenerationTaskHandle;
  wake: () => Promise<MediaGenerationCompletionWakeOutcome>;
  beforeRetry?: () => void;
  /** Test-only overrides for the hard bounds; production uses the constants above. */
  boundsOverride?: {
    handoffTimeoutMs?: number;
    queuedTimeoutMs?: number;
    maxAttempts?: number;
    retryDelaysMs?: readonly number[];
  };
}): Promise<MediaGenerationCompletionWakeOutcome> {
  const bounds = params.boundsOverride;
  const handoffTimeoutMs =
    bounds?.handoffTimeoutMs ?? MEDIA_GENERATION_COMPLETION_HANDOFF_TIMEOUT_MS;
  const queuedTimeoutMs =
    bounds?.queuedTimeoutMs ?? MEDIA_GENERATION_COMPLETION_HANDOFF_QUEUED_TIMEOUT_MS;
  const maxAttempts = bounds?.maxAttempts ?? MEDIA_GENERATION_COMPLETION_HANDOFF_MAX_ATTEMPTS;
  const retryDelaysMs =
    bounds?.retryDelaysMs ?? MEDIA_GENERATION_COMPLETION_HANDOFF_RETRY_DELAYS_MS;
  const deadline = monotonicNow() + handoffTimeoutMs;
  let outcome = await params.wake();
  let retryIndex = 0;
  let queueOwnsCompletion = false;
  let queuedObservationStartMs = 0;
  while (outcome.status === "pending" || outcome.status === "queued") {
    if (outcome.status === "queued" && !queueOwnsCompletion) {
      queueOwnsCompletion = true;
      queuedObservationStartMs = monotonicNow();
      updateMediaGenerationOperation(params.handle.runId, { completionDelivery: "queued" });
    }
    const remainingMs = deadline - monotonicNow();
    const queuedRemainingMs = queuedTimeoutMs - (monotonicNow() - queuedObservationStartMs);
    const boundedRemainingMs = queueOwnsCompletion ? queuedRemainingMs : remainingMs;
    if (boundedRemainingMs <= 0) {
      throw new Error(
        queueOwnsCompletion
          ? "queued media completion did not settle within the queued-observation window"
          : "media completion did not settle before the handoff deadline",
      );
    }
    if (retryIndex + 1 >= maxAttempts) {
      throw new Error(
        `media completion wake retry cap exhausted after ${retryIndex + 1} attempts; treating rejection as terminal`,
      );
    }
    const delayMs = computeBackoffSchedule(retryDelaysMs, retryIndex + 1);
    const retryDelayMs = Math.min(delayMs, boundedRemainingMs);
    await sleepWithAbort(retryDelayMs, undefined, { ref: false });
    if (
      queueOwnsCompletion &&
      (delayMs >= boundedRemainingMs ||
        monotonicNow() - queuedObservationStartMs >= queuedTimeoutMs)
    ) {
      throw new Error(
        "queued media completion did not settle within the queued-observation window",
      );
    }
    params.beforeRetry?.();
    outcome = await params.wake();
    retryIndex += 1;
  }
  return outcome;
}

function touchMediaGenerationTaskRunContext(handle: MediaGenerationTaskHandle) {
  if (!isMediaGenerationOperationCurrent(handle.runId)) {
    return;
  }
  registerGeneratedMediaTaskActivity(
    handle.runId,
    handle.requesterSessionKey,
    handle.requesterAgentId,
  );
  registerAgentRunContext(handle.runId, {
    sessionKey: handle.requesterSessionKey,
    agentId: handle.requesterAgentId,
    lastActiveAt: Date.now(),
  });
}

export function captureMediaGenerationAdmission(
  assertSourceCurrent?: SessionSourceAssertion,
): SessionSourceAssertion {
  const generation = getAgentRunLifecycleGeneration();
  const env = captureSessionTranscriptStorageEnvironment(process.env);
  return composeSessionSourceAssertion(
    [composePreparedOnlySessionSource(getGatewayToolCallerIdentity()), assertSourceCurrent],
    (assertSource) => {
      assertSource();
      if (
        generation !== getAgentRunLifecycleGeneration() ||
        !sameSessionTranscriptStorageEnvironment(
          env,
          captureSessionTranscriptStorageEnvironment(process.env),
        )
      ) {
        throw new Error("Media generation admission owner is no longer current");
      }
    },
  );
}

async function createMediaGenerationTaskRun(
  params: CreateMediaGenerationTaskRunParams & {
    toolName: string;
    taskKind: string;
    queuedProgressSummary: string;
  },
): Promise<MediaGenerationTaskHandle | null> {
  const sessionKey = params.sessionKey?.trim();
  if (!sessionKey) {
    return null;
  }
  const requesterRunSessionKey = params.requesterRunSessionKey?.trim() || sessionKey;
  const runId = `tool:${params.toolName}:${crypto.randomUUID()}`;
  const gatewayScope = getPluginRuntimeGatewayRequestScope();
  const resolveGatewayContext = captureGatewayContextResolver(
    getGatewayToolCallerIdentity()?.gatewayContextResolver ??
      gatewayScope?.resolveGatewayContext ??
      gatewayScope?.context?.resolveGatewayContext,
  );
  const assertCurrent = captureMediaGenerationAdmission(params.assertCurrent);
  const env = captureSessionTranscriptStorageEnvironment(process.env);
  assertCurrent();
  try {
    const cfg = getRuntimeConfig();
    const agentId = tryResolveSubagentRequesterAgentId(
      cfg,
      requesterRunSessionKey,
      params.requesterAgentId,
    );
    const canonicalKey = resolveRequesterStoreKey(
      cfg,
      requesterRunSessionKey,
      params.requesterAgentId,
    );
    const storePath = agentId
      ? resolveSessionStorePathCore(cfg.session?.store, { agentId })
      : undefined;
    const entry =
      agentId && storePath
        ? await readSessionEntryReadOnlyInWorker(
            {
              agentId,
              storePath,
              env,
              sessionKey:
                requesterRunSessionKey === "main" ||
                requesterRunSessionKey === normalizeMainKey(cfg.session?.mainKey)
                  ? canonicalKey
                  : requesterRunSessionKey,
              hydrateSkillPromptRefs: false,
            },
            assertCurrent,
          )
        : undefined;
    assertCurrent();
    const internalOrigin =
      normalizeMessageChannel(params.requesterOrigin?.channel) === INTERNAL_MESSAGE_CHANNEL;
    const requesterOrigin =
      internalOrigin && params.inputProvenance?.kind === "external_user"
        ? { channel: INTERNAL_MESSAGE_CHANNEL }
        : resolveAnnounceOrigin(
            entry,
            internalOrigin
              ? {
                  accountId: params.requesterOrigin?.accountId,
                  threadId: params.requesterOrigin?.threadId,
                }
              : params.requesterOrigin,
          );
    const requesterTranscript =
      entry?.sessionId && agentId && storePath
        ? {
            ...captureSessionTranscriptTargetBinding({
              agentId,
              env,
              sessionKey: canonicalKey,
              sessionId: entry.sessionId,
              storePath,
            }),
            lifecycleRevision: entry.lifecycleRevision ?? null,
          }
        : undefined;
    if (params.deliveryMode === "review" && entry?.incognito) {
      throw new Error("Review-before-delivery requires a durable chat session");
    }
    const deliveryQueueContext = requesterTranscript
      ? captureOpenClawStateWorkerContext()
      : undefined;
    const input = params.inputProvenance;
    let requestedThreadOrigin: MediaGenerationTaskHandle["requestedThreadOrigin"] =
      params.inboundEventKind === "user_request" && input?.kind === "external_user"
        ? params.requesterOrigin
        : undefined;
    if (
      requesterTranscript &&
      input?.kind === "inter_session" &&
      input.sourceTool === params.toolName &&
      input.sourceSessionKey?.startsWith(params.toolName + ":")
    ) {
      requestedThreadOrigin = "private";
      const source = findMediaGenerationOperation(
        input.sourceSessionKey.slice(params.toolName.length + 1),
      );
      if (
        source?.boundReplyOrigin &&
        source.requesterSessionKey === sessionKey &&
        source.requesterAgentId === params.requesterAgentId &&
        source.requesterStorePath === requesterTranscript.storePath &&
        matchesSessionGeneration(
          {
            exact: "transcript",
            sessionId: source.requesterSessionId,
            lifecycleRevision: source.requesterLifecycleRevision,
          },
          entry,
        )
      ) {
        requestedThreadOrigin = source.boundReplyOrigin;
      }
    }
    const task = createMediaGenerationOperation({
      taskId: runId,
      status: "running",
      taskKind: params.taskKind,
      sourceId: params.providerId ? `${params.toolName}:${params.providerId}` : params.toolName,
      requesterSessionKey: sessionKey,
      requesterAgentId: params.requesterAgentId,
      requesterSessionId: requesterTranscript?.sessionId,
      requesterStorePath: requesterTranscript?.storePath,
      requesterLifecycleRevision: requesterTranscript?.lifecycleRevision,
      runId,
      task: params.prompt,
      progressSummary: params.queuedProgressSummary,
    });
    const detach = Boolean(requesterTranscript) && shouldDetachMediaGenerationTask(sessionKey);
    const handle = {
      taskId: task.taskId,
      runId,
      requesterSessionKey: sessionKey,
      requesterAgentId: params.requesterAgentId,
      requesterOrigin,
      requestedThreadOrigin,
      detach,
      deliveryMode: params.deliveryMode,
      deliveryQueueContext,
      acceptedOperation: task,
      requesterTranscript,
      requesterSettlement:
        detach && requesterTranscript
          ? captureSessionControllerSettlement({
              target: captureSessionTarget({
                storeScope: requesterTranscript.storePath,
                sessionKey: requesterTranscript.sessionKey,
                incarnation: requesterTranscript.sessionId,
                agentId: requesterTranscript.agentId,
              }),
            })
          : undefined,
      resolveGatewayContext,
      taskLabel: params.prompt,
    };
    touchMediaGenerationTaskRunContext(handle);
    return handle;
  } catch (error) {
    assertCurrent();
    log.warn("Failed to admit media generation", {
      sessionKey,
      toolName: params.toolName,
      providerId: params.providerId,
      error,
    });
    return null;
  }
}

function recordMediaGenerationTaskProgress(params: RecordMediaGenerationTaskProgressParams) {
  if (!params.handle) {
    return;
  }
  touchMediaGenerationTaskRunContext(params.handle);
  updateMediaGenerationOperation(params.handle.runId, {
    progressSummary: params.progressSummary,
    ...(params.provider ? { provider: params.provider } : {}),
    ...(params.model ? { model: params.model } : {}),
    ...(params.usedFallback ? { usedFallback: true } : {}),
  });
}

function clearMediaGenerationTaskRunContext(handle: MediaGenerationTaskHandle): void {
  clearGeneratedMediaTaskActivity(handle.runId);
  clearAgentRunContext(handle.runId);
}

export function createDefaultMediaGenerateBackgroundScheduler(params: {
  toolName: string;
  onCrash: (message: string, meta?: Record<string, unknown>) => void;
}): MediaGenerateBackgroundScheduler {
  return (work) => {
    runInDetachedAsyncContext(() => {
      runOutsideAsyncWorkScope(() => {
        queueMicrotask(() => {
          void work().catch((error: unknown) => {
            params.onCrash(`Detached ${params.toolName} job crashed`, { error });
          });
        });
      });
    });
  };
}

export function scheduleMediaGenerationTaskCompletion(params: {
  lifecycle: ReturnType<typeof createMediaGenerationTaskLifecycle>;
  handle: MediaGenerationTaskHandle;
  scheduleBackgroundWork: MediaGenerateBackgroundScheduler;
  progressSummary: string;
  toolName: string;
  run: () => Promise<MediaGenerationExecutionResult>;
  onWakeFailure: (message: string, meta?: Record<string, unknown>) => void;
  /** Test-only override for the hard retry bounds; production callers omit it. */
  boundsOverride?: {
    maxAttempts?: number;
  };
}) {
  const reportFailure = (message: string, meta?: { error: unknown }) =>
    params.onWakeFailure(message, {
      taskId: params.handle.taskId,
      runId: params.handle.runId,
      ...meta,
    });
  const runBackgroundWork = async () => {
    let executed: MediaGenerationExecutionResult;
    if (!isMediaGenerationOperationCurrent(params.handle.runId)) {
      return;
    }
    try {
      const interval = setInterval(() => {
        recordMediaGenerationTaskProgress({
          handle: params.handle,
          progressSummary: params.progressSummary,
        });
      }, MEDIA_GENERATION_TASK_KEEPALIVE_INTERVAL_MS);
      interval.unref();
      try {
        executed = await params.run();
      } finally {
        clearInterval(interval);
      }
    } catch (error) {
      if (!isMediaGenerationOperationCurrent(params.handle.runId)) {
        clearMediaGenerationTaskRunContext(params.handle);
        return;
      }
      try {
        const wakeOutcome = await wakeMediaGenerationTaskCompletionWithRetry({
          handle: params.handle,
          wake: async () =>
            await params.lifecycle.wakeTaskCompletion({
              handle: params.handle,
              status: "error",
              statusLabel: "failed",
              result: formatToolErrorMessage(error),
            }),
        });
        if (wakeOutcome.status !== "delivered") {
          reportFailure(`${params.toolName} failure completion delivery was not confirmed`);
        }
      } catch (wakeError) {
        reportFailure(`${params.toolName} failure wake failed`, { error: wakeError });
      }
      params.lifecycle.failTaskRun({ handle: params.handle });
      return;
    }

    if (
      !isMediaGenerationOperationCurrent(params.handle.runId) &&
      !hasMediaGenerationCustodyObligation(params.handle)
    ) {
      clearMediaGenerationTaskRunContext(params.handle);
      return;
    }
    const recordCompletionDeliveryProgress = () => {
      try {
        params.lifecycle.recordTaskProgress({
          handle: params.handle,
          progressSummary: MEDIA_GENERATION_DELIVERING_COMPLETION_PROGRESS,
        });
      } catch (error) {
        reportFailure(`${params.toolName} completion progress update failed`, { error });
      }
    };
    recordCompletionDeliveryProgress();
    let terminalResult: RequiredCompletionTerminalResult | undefined;
    try {
      const wakeOutcome = await wakeMediaGenerationTaskCompletionWithRetry({
        handle: params.handle,
        wake: async () =>
          await params.lifecycle.wakeTaskCompletion({
            handle: params.handle,
            status: "ok",
            statusLabel: "completed successfully",
            result: executed.wakeResult,
            attachments: executed.attachments,
            mediaUrls: executed.mediaUrls,
          }),
        beforeRetry: recordCompletionDeliveryProgress,
        boundsOverride: params.boundsOverride,
      });
      if (wakeOutcome.status !== "delivered") {
        const failureReason = "completion delivery was not confirmed after successful generation";
        terminalResult = { terminalOutcome: "blocked" };
        reportFailure(`${params.toolName} ${failureReason}`);
      }
    } catch (error) {
      terminalResult = { terminalOutcome: "blocked" };
      reportFailure(`${params.toolName} completion wake failed after successful generation`, {
        error,
      });
    }
    try {
      await retainBlockedMediaCompletion({
        handle: params.handle,
        terminalResult,
        attachments: executed.attachments,
        mediaUrls: executed.mediaUrls,
      });
    } catch (error) {
      reportFailure(`${params.toolName} blocked completion retention failed`, { error });
    }
    try {
      params.lifecycle.completeTaskRun({
        handle: params.handle,
        count: executed.count,
        terminalResult,
      });
    } catch (error) {
      reportFailure(`${params.toolName} completion state update failed`, { error });
      params.lifecycle.failTaskRun({
        handle: params.handle,
      });
    }
  };
  params.scheduleBackgroundWork(() => runWithoutOwnedSessionTranscriptWrites(runBackgroundWork));
}

export function createMediaGenerationTaskLifecycle(kind: "image" | "music" | "video") {
  const taskKind = (
    {
      image: IMAGE_GENERATION_TASK_KIND,
      music: MUSIC_GENERATION_TASK_KIND,
      video: VIDEO_GENERATION_TASK_KIND,
    } as const
  )[kind];
  const toolName = `${kind}_generate`;
  const title = `${kind.charAt(0).toUpperCase()}${kind.slice(1)}`;
  return {
    createTaskRun(
      this: void,
      runParams: CreateMediaGenerationTaskRunParams,
    ): Promise<MediaGenerationTaskHandle | null> {
      return createMediaGenerationTaskRun({
        ...runParams,
        toolName,
        taskKind,
        queuedProgressSummary: `Queued ${kind} generation`,
      });
    },

    recordTaskProgress: recordMediaGenerationTaskProgress,

    completeTaskRun(params: CompleteMediaGenerationTaskRunParams) {
      if (!params.handle) {
        return;
      }
      try {
        const generatedLabel = kind === "music" ? "track" : kind;
        const progressSummary = `Generated ${params.count} ${generatedLabel}${params.count === 1 ? "" : "s"}`;
        updateMediaGenerationOperation(params.handle.runId, {
          status: "succeeded",
          endedAt: Date.now(),
          progressSummary,
          terminalOutcome: params.terminalResult?.terminalOutcome,
        });
      } finally {
        clearMediaGenerationTaskRunContext(params.handle);
      }
    },

    failTaskRun(params: FailMediaGenerationTaskRunParams) {
      if (!params.handle) {
        return;
      }
      try {
        updateMediaGenerationOperation(params.handle.runId, {
          status: "failed",
          endedAt: Date.now(),
          progressSummary: `${title} generation failed`,
        });
      } finally {
        clearMediaGenerationTaskRunContext(params.handle);
      }
    },

    async wakeTaskCompletion(completionParams: WakeMediaGenerationTaskCompletionParams) {
      return await wakeMediaGenerationTaskCompletion({
        ...completionParams,
        eventSource: taskKind,
        announceType: `${kind} generation task`,
        toolName,
        completionLabel: kind,
      });
    },
  };
}
