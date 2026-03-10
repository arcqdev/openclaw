import type { OpenClawConfig } from "../config/config.js";
import {
  createInternalHookEvent,
  triggerInternalHook,
  type AcpLifecycleHookOrigin,
  type AcpLifecyclePhase,
} from "../hooks/internal-hooks.js";

export type EmitAcpLifecycleEventInput = {
  cfg?: OpenClawConfig;
  sessionKey: string;
  phase: AcpLifecyclePhase;
  agentId?: string;
  backend?: string;
  requestId?: string;
  mode?: string;
  durationMs?: number;
  stopReason?: string;
  error?: string;
  reason?: string;
  source?: string;
  origin?: AcpLifecycleHookOrigin;
};

export async function emitAcpLifecycleEvent(input: EmitAcpLifecycleEventInput): Promise<void> {
  const sessionKey = input.sessionKey.trim();
  if (!sessionKey) {
    return;
  }
  await triggerInternalHook(
    createInternalHookEvent("acp", "lifecycle", sessionKey, {
      phase: input.phase,
      cfg: input.cfg,
      agentId: input.agentId,
      backend: input.backend,
      requestId: input.requestId,
      mode: input.mode,
      durationMs: input.durationMs,
      stopReason: input.stopReason,
      error: input.error,
      reason: input.reason,
      source: input.source,
      origin: input.origin,
    }),
  );
}
