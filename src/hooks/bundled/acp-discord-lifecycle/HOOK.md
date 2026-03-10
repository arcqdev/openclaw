---
name: acp-discord-lifecycle
description: "Post ACP lifecycle notices back into Discord threads with channel fallback"
homepage: https://docs.openclaw.ai/automation/hooks#acp-discord-lifecycle
metadata:
  {
    "openclaw":
      {
        "emoji": "🧵",
        "events": ["acp:lifecycle"],
        "requires": { "config": ["channels.discord.enabled"] },
        "install": [{ "id": "bundled", "kind": "bundled", "label": "Bundled with OpenClaw" }],
      },
  }
---

# ACP Discord Lifecycle Hook

Posts deterministic ACP lifecycle notices back into Discord using the same agent/account when possible.

## Events

- `session_started`
- `turn_started`
- `turn_completed`
- `task_completed`
- `error`
- `stale_timeout`

## Routing behavior

1. Prefer the bound ACP Discord thread for the target session.
2. If no thread target is available, fall back to the originating Discord channel on the same account.
3. Hook failures are logged and never crash the ACP flow.

## Configuration

```json
{
  "hooks": {
    "internal": {
      "enabled": true,
      "entries": {
        "acp-discord-lifecycle": {
          "enabled": true,
          "timeoutMs": 5000,
          "phases": [
            "session_started",
            "turn_started",
            "turn_completed",
            "task_completed",
            "error",
            "stale_timeout"
          ]
        }
      }
    }
  }
}
```

## Options

- `timeoutMs` (number): per-notice delivery timeout in milliseconds. Default: `5000`.
- `phases` (string[]): optional allowlist of lifecycle phases to emit.

## Rollout

1. Enable internal hooks.
2. Enable `acp-discord-lifecycle`.
3. Run one ACP session in a Discord thread and confirm notices appear there.
4. Test a non-thread Discord channel to confirm parent-channel fallback.

## Rollback

Disable the hook entry and restart the gateway:

```bash
openclaw hooks disable acp-discord-lifecycle
openclaw gateway restart
```
