import { routeReply } from "../../../auto-reply/reply/route-reply.js";
import type { OpenClawConfig } from "../../../config/config.js";
import { resolveChannelIdForBinding } from "../../../discord/monitor/thread-bindings.discord-api.js";
import { getThreadBindingManager } from "../../../discord/monitor/thread-bindings.js";
import { getThreadBindingToken } from "../../../discord/monitor/thread-bindings.state.js";
import { createBoundDeliveryRouter } from "../../../infra/outbound/bound-delivery-router.js";
import {
  getSessionBindingService,
  type ConversationRef,
} from "../../../infra/outbound/session-binding-service.js";
import { createSubsystemLogger } from "../../../logging/subsystem.js";
import { normalizeAccountId } from "../../../routing/session-key.js";
import { resolveHookConfig } from "../../config.js";
import { isAcpLifecycleEvent, type HookHandler } from "../../hooks.js";

const HOOK_KEY = "acp-discord-lifecycle";
const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_TIMEOUT_MS = 30_000;
const log = createSubsystemLogger(HOOK_KEY);

const DEFAULT_PHASES = new Set([
  "session_started",
  "turn_started",
  "turn_completed",
  "task_completed",
  "error",
  "stale_timeout",
]);

type DiscordLifecycleDestination = {
  to: string;
  accountId?: string;
  threadId?: string;
  routeMode: "bound-thread" | "single-binding" | "origin-parent" | "origin-channel";
};

function normalizeString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed || undefined;
  }
  if (typeof value === "number" || typeof value === "bigint") {
    const trimmed = `${value}`.trim();
    return trimmed || undefined;
  }
  return undefined;
}

function normalizeTimeoutMs(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_TIMEOUT_MS;
  }
  return Math.min(MAX_TIMEOUT_MS, Math.max(250, Math.floor(raw)));
}

function resolveEnabledPhases(hookConfig: Record<string, unknown>): Set<string> {
  const configured = hookConfig.phases;
  if (!Array.isArray(configured)) {
    return DEFAULT_PHASES;
  }
  const normalized = configured
    .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
    .filter(Boolean);
  return normalized.length > 0 ? new Set(normalized) : DEFAULT_PHASES;
}

function resolveLifecycleMessage(params: {
  phase: string;
  agentId?: string;
  backend?: string;
  durationMs?: number;
  stopReason?: string;
  error?: string;
  reason?: string;
}): string {
  const agentLabel = params.agentId ? ` · agent: ${params.agentId}` : "";
  const backendLabel = params.backend ? ` · backend: ${params.backend}` : "";
  const durationLabel =
    typeof params.durationMs === "number" && Number.isFinite(params.durationMs)
      ? ` · ${Math.max(0, Math.floor(params.durationMs))}ms`
      : "";
  const stopReasonLabel = params.stopReason ? ` · stop: ${params.stopReason}` : "";
  switch (params.phase) {
    case "session_started":
      return `🟢 ACP session started${agentLabel}${backendLabel}`;
    case "turn_started":
      return `🟡 ACP turn started${agentLabel}`;
    case "turn_completed":
      return `✅ ACP turn completed${durationLabel}${stopReasonLabel}`;
    case "task_completed":
      return `🏁 ACP task completed${durationLabel}${stopReasonLabel}`;
    case "error":
      return `❌ ACP error${agentLabel}${params.error ? ` · ${params.error}` : ""}`;
    case "stale_timeout":
      return `⚠️ ACP session stale/abandoned${params.reason ? ` · ${params.reason}` : ""}`;
    default:
      return `ℹ️ ACP lifecycle update · ${params.phase}`;
  }
}

function toRequesterConversation(context: Record<string, unknown>): ConversationRef | undefined {
  const origin = context.origin;
  if (!origin || typeof origin !== "object") {
    return undefined;
  }
  const channel = normalizeString((origin as { channel?: unknown }).channel)?.toLowerCase();
  if (channel !== "discord") {
    return undefined;
  }
  const accountId = normalizeAccountId(
    normalizeString((origin as { accountId?: unknown }).accountId),
  );
  const threadId = normalizeString((origin as { threadId?: unknown }).threadId);
  const to = normalizeString((origin as { to?: unknown }).to);
  const conversationId =
    threadId || (to?.startsWith("channel:") ? to.slice("channel:".length) : undefined);
  if (!conversationId) {
    return undefined;
  }
  return {
    channel,
    accountId,
    conversationId,
    parentConversationId: normalizeString(
      (origin as { parentConversationId?: unknown }).parentConversationId,
    ),
  };
}

async function resolveOriginParentChannel(context: Record<string, unknown>): Promise<{
  to?: string;
  accountId?: string;
} | null> {
  const origin = context.origin;
  if (!origin || typeof origin !== "object") {
    return null;
  }
  const channel = normalizeString((origin as { channel?: unknown }).channel)?.toLowerCase();
  if (channel !== "discord") {
    return null;
  }
  const accountId = normalizeAccountId(
    normalizeString((origin as { accountId?: unknown }).accountId),
  );
  const parentTo = normalizeString((origin as { parentTo?: unknown }).parentTo);
  if (parentTo) {
    return { to: parentTo, accountId };
  }
  const parentConversationId = normalizeString(
    (origin as { parentConversationId?: unknown }).parentConversationId,
  );
  if (parentConversationId) {
    return { to: `channel:${parentConversationId}`, accountId };
  }
  const threadId = normalizeString((origin as { threadId?: unknown }).threadId);
  if (!threadId) {
    return null;
  }
  const manager = getThreadBindingManager(accountId);
  const cachedParentId = manager?.getByThreadId(threadId)?.channelId?.trim();
  if (cachedParentId) {
    return { to: `channel:${cachedParentId}`, accountId };
  }
  const resolvedParentId = await resolveChannelIdForBinding({
    accountId,
    token: getThreadBindingToken(accountId),
    threadId,
  });
  if (!resolvedParentId) {
    return null;
  }
  return { to: `channel:${resolvedParentId}`, accountId };
}

async function resolveDiscordDestination(params: {
  sessionKey: string;
  context: Record<string, unknown>;
}): Promise<DiscordLifecycleDestination | null> {
  const service = getSessionBindingService();
  const requester = toRequesterConversation(params.context);
  const route = createBoundDeliveryRouter(service).resolveDestination({
    eventKind: "task_completion",
    targetSessionKey: params.sessionKey,
    requester,
    failClosed: false,
  });
  if (route.binding && route.binding.conversation.channel === "discord") {
    const conversationId = route.binding.conversation.conversationId.trim();
    if (conversationId) {
      return {
        to: `channel:${conversationId}`,
        accountId: route.binding.conversation.accountId,
        threadId: conversationId,
        routeMode: requester ? "bound-thread" : "single-binding",
      };
    }
  }

  const origin = params.context.origin;
  if (!origin || typeof origin !== "object") {
    return null;
  }
  const channel = normalizeString((origin as { channel?: unknown }).channel)?.toLowerCase();
  if (channel !== "discord") {
    return null;
  }

  const parentFallback = await resolveOriginParentChannel(params.context);
  if (parentFallback?.to) {
    return {
      to: parentFallback.to,
      accountId: parentFallback.accountId,
      routeMode: "origin-parent",
    };
  }

  const to = normalizeString((origin as { to?: unknown }).to);
  if (!to) {
    return null;
  }
  return {
    to,
    accountId: normalizeAccountId(normalizeString((origin as { accountId?: unknown }).accountId)),
    routeMode: "origin-channel",
  };
}

const acpDiscordLifecycleHook: HookHandler = async (event) => {
  if (!isAcpLifecycleEvent(event)) {
    return;
  }

  const hookConfig = resolveHookConfig(event.context.cfg, HOOK_KEY);
  if (!hookConfig || hookConfig.enabled === false) {
    return;
  }
  const enabledPhases = resolveEnabledPhases(hookConfig as Record<string, unknown>);
  if (!enabledPhases.has(event.context.phase)) {
    return;
  }

  const destination = await resolveDiscordDestination({
    sessionKey: event.sessionKey,
    context: event.context,
  });
  if (!destination) {
    return;
  }

  const text = resolveLifecycleMessage({
    phase: event.context.phase,
    agentId: event.context.agentId,
    backend: event.context.backend,
    durationMs: event.context.durationMs,
    stopReason: event.context.stopReason,
    error: event.context.error,
    reason: event.context.reason,
  });
  const timeoutMs = normalizeTimeoutMs((hookConfig as Record<string, unknown>).timeoutMs);
  const abortSignal =
    typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
      ? AbortSignal.timeout(timeoutMs)
      : undefined;

  const result = await routeReply({
    payload: { text },
    channel: "discord",
    to: destination.to,
    accountId: destination.accountId,
    threadId: destination.threadId,
    sessionKey: event.sessionKey,
    cfg: event.context.cfg ?? ({} as OpenClawConfig),
    abortSignal,
    mirror: false,
  });
  if (!result.ok) {
    log.warn(
      `delivery failed phase=${event.context.phase} route=${destination.routeMode} session=${event.sessionKey}: ${result.error ?? "unknown error"}`,
    );
  }
};

export default acpDiscordLifecycleHook;
