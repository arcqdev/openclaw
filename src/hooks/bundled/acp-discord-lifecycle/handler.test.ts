import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenClawConfig } from "../../../config/config.js";
import { createHookEvent, type HookHandler } from "../../hooks.js";

type RouterResult = {
  binding: { conversation: { channel: string; accountId: string; conversationId: string } } | null;
  mode: string;
  reason: string;
};

const hookMocks = vi.hoisted(() => ({
  routeReply: vi.fn(
    async () =>
      ({ ok: true, messageId: "msg-1" }) as { ok: boolean; messageId?: string; error?: string },
  ),
  resolveDestination: vi.fn<() => RouterResult>(() => ({
    binding: {
      conversation: {
        channel: "discord",
        accountId: "work",
        conversationId: "thread-1",
      },
    },
    mode: "bound",
    reason: "requester-match",
  })),
  getByThreadId: vi.fn<(threadId?: string) => { channelId: string } | undefined>(() => undefined),
  resolveChannelIdForBinding: vi.fn(async () => null as string | null),
}));

vi.mock("../../../auto-reply/reply/route-reply.js", () => ({
  routeReply: hookMocks.routeReply,
}));

vi.mock("../../../infra/outbound/bound-delivery-router.js", () => ({
  createBoundDeliveryRouter: () => ({
    resolveDestination: hookMocks.resolveDestination,
  }),
}));

vi.mock("../../../discord/monitor/thread-bindings.js", () => ({
  getThreadBindingManager: vi.fn(() => ({
    getByThreadId: hookMocks.getByThreadId,
  })),
}));

vi.mock("../../../discord/monitor/thread-bindings.state.js", () => ({
  getThreadBindingToken: vi.fn(() => "token-1"),
}));

vi.mock("../../../discord/monitor/thread-bindings.discord-api.js", () => ({
  resolveChannelIdForBinding: hookMocks.resolveChannelIdForBinding,
}));

let handler: HookHandler;

beforeAll(async () => {
  ({ default: handler } = await import("./handler.js"));
});

beforeEach(() => {
  hookMocks.routeReply.mockClear().mockResolvedValue({ ok: true, messageId: "msg-1" });
  hookMocks.resolveDestination.mockClear().mockReturnValue({
    binding: {
      conversation: {
        channel: "discord",
        accountId: "work",
        conversationId: "thread-1",
      },
    },
    mode: "bound",
    reason: "requester-match",
  });
  hookMocks.getByThreadId.mockClear().mockReturnValue(undefined);
  hookMocks.resolveChannelIdForBinding.mockClear().mockResolvedValue(null);
});

function makeConfig(overrides?: Record<string, unknown>): OpenClawConfig {
  return {
    channels: {
      discord: {
        enabled: true,
      },
    },
    hooks: {
      internal: {
        enabled: true,
        entries: {
          "acp-discord-lifecycle": {
            enabled: true,
            ...overrides,
          },
        },
      },
    },
  } as OpenClawConfig;
}

function makeEvent(params?: {
  phase?: string;
  cfg?: OpenClawConfig;
  origin?: Record<string, unknown>;
}) {
  return createHookEvent("acp", "lifecycle", "agent:codex:acp:session-1", {
    cfg: params?.cfg ?? makeConfig(),
    phase: params?.phase ?? "turn_started",
    agentId: "codex",
    backend: "acpx",
    origin:
      params?.origin ??
      ({
        channel: "discord",
        accountId: "work",
        to: "channel:thread-1",
        threadId: "thread-1",
      } satisfies Record<string, unknown>),
  });
}

describe("acp-discord-lifecycle hook", () => {
  it("routes to the bound Discord thread when available", async () => {
    await handler(makeEvent());

    expect(hookMocks.routeReply).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "discord",
        to: "channel:thread-1",
        accountId: "work",
        threadId: "thread-1",
        sessionKey: "agent:codex:acp:session-1",
        mirror: false,
      }),
    );
  });

  it("falls back to the parent Discord channel when thread routing is unavailable", async () => {
    hookMocks.resolveDestination.mockReturnValue({
      binding: null,
      mode: "fallback",
      reason: "no-requester-match",
    });
    hookMocks.getByThreadId.mockReturnValue({ channelId: "channel-9" });

    await handler(makeEvent());

    expect(hookMocks.routeReply).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "discord",
        to: "channel:channel-9",
        accountId: "work",
        threadId: undefined,
      }),
    );
  });

  it("honors the configured phase allowlist", async () => {
    await handler(
      makeEvent({
        cfg: makeConfig({ phases: ["error"] }),
      }),
    );

    expect(hookMocks.routeReply).not.toHaveBeenCalled();
  });

  it("does not throw when delivery fails", async () => {
    hookMocks.routeReply.mockResolvedValue({ ok: false, error: "boom" });

    await expect(handler(makeEvent({ phase: "error" }))).resolves.toBeUndefined();
  });
});
