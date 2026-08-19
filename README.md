# dsh-approve-for-me

DeepSeek Harness (DSH) web-profile bundle: **Approve For Me**, a codex-guardian-style automatic review of escalation/approval requests.

When a session runs in one of the two Approve For Me modes, every approval request (the `approval/request` waterfall — sandbox escalations, wider-permission retries, and other askers) is reviewed by a configured reviewer model **before** the human is asked:

- **Approve For Me (Accept Only)** — the reviewer auto-approves low-risk requests; requests the reviewer would deny are still surfaced to you for a manual decision.
- **Approve For Me (Accept & Refuse)** — the reviewer auto-approves low-risk requests and auto-rejects high-risk ones; no manual interaction.

Both modes run on the `workspace-write` sandbox with the `ask` approval policy. The reviewer only sees escalation asks; `ask_user_question` multiple-choice questions and plan-mode confirmations are not touched.

## How it works

- The plugin bundle mounts **between** `@deepseek-ai/dsh-base` and `@deepseek-ai/dsh-web-app`, so its `approval/request` waterfall listener registers before the browser answerer (`dsh-host-apiproxy`) and can claim an ask first.
- Mode detection: the session's durable `permission/preset` event (folded with `effectivePermissionPreset`).
- Reviewer call: one `ctx.llm.stream()` call per ask — system prompt = codex policy template + tenant security policy + strict JSON output contract; user prompt = environment context + a budget-truncated transcript of the session + the exact approval request (tool, reason, planned action arguments).
- Decision matrix:

| Reviewer result | Accept Only | Accept & Refuse | Other modes |
| --- | --- | --- | --- |
| `allow` | auto-approve (`allowed-once`) | auto-approve (`allowed-once`) | — |
| `deny` | manual (falls through to you) | auto-reject (`rejected`) | — |
| failure / timeout / invalid output / unconfigured | manual | auto-reject (fail closed) | — |
| request aborted | `cancelled` | `cancelled` | — |

- Fail-closed throughout: the reviewer never *opens* permissions. Timeout is 90s by default; the reviewer runs with `temperature: 0`.

## In-conversation UI

Every decision the reviewer makes is recorded as a durable, log-only
`command/run` event named `approve-for-me-review` (a plugin-specific event
type would be unknown to the harness build and would make persisted sessions
refuse to reload, so the record rides a known log-only event instead; it
never enters the model transcript). The client renders it in the chat flow,
in the same row style as tool calls:

- **Decision rows** — `<icon> Approve For Me · 已批准/已拒绝/未通过 … · 风险:<低/中/高/核心>`, expandable to the reviewer's rationale, risk level, user authorization, mode, and verdict. Green check = approved, red cross = rejected, amber warning = escalated.
- **Accept Only warning panel** — when the reviewer denies (or the review fails) in Accept Only mode, the request still reaches you, but the approval prompt is taken over by a warning-styled panel: a red/amber strip with a warning icon and the risk badge ("Approve For Me 未通过该请求 · 风险评估 · 核心"), the original asker reason, the shell command when visible, the reviewer's rationale, and Reject / Allow-once buttons. Every other approval keeps the shipped prompt.

## Settings

The **Approve For Me** settings page (Settings → Approve For Me) picks the reviewer provider, model, and reasoning effort from the same model catalog the composer selector uses, persisted to the `approve-for-me` settings namespace (`settings.yaml`). The three pickers use the composer model selector's pill + dropdown-menu design (no native `<select>`). With no reviewer configured the two modes behave like Workspace Write (manual approval).

## Package layout

```
cordis.patch.yml   bundle patch: restates the permission preset table (adds the
                   two modes) and inserts the dual-face row
src/host.ts        host half: answerer listener + settings namespace + durable
                   review records
src/review/*       decision-record payload helpers (browser-safe, shared with
                   the client) and the reviewer prompt/transcript/parse/call
src/client.tsx     client half: settings page, chat decision rows, Accept Only
                   warning panel, mode/settings icon enhancements
lib/index.js       built host plugin
lib/client.js      built client plugin (ModuleLoader factory wrapper)
```

## Install into a web profile

1. Add the dependency and the bundle entry to `<DSH_HOME>/profiles/web/package.json`:

```json
{
  "dependencies": {
    "dsh-approve-for-me": "link:../path/to/dsh-approve-for-me"
  },
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base",
        "dsh-approve-for-me",
        "@deepseek-ai/dsh-web-app"
      ]
    }
  }
}
```

**The bundle order matters**: `dsh-approve-for-me` must sit after `@deepseek-ai/dsh-base` and before `@deepseek-ai/dsh-web-app`, or the browser answerer would claim every ask first and the feature would silently do nothing.

2. Run `npm install` (or `pnpm install`) inside `profiles/web`.
3. **Restart the web profile.** Rows are composed at startup; the web profile's HMR is disabled.

Rollback: remove the dependency + bundle entry, install, restart.

## Development

```sh
npm install          # workspace dev dependencies
npm run build        # esbuild → lib/index.js + lib/client.js
npm test             # in-process node:test suite
npm run typecheck
```

After rebuilding, `npm install` again inside the profile (for `file:`-installed copies) or just restart the profile (for `link:`-installed copies).

## Known limitations (v1)

- When the reviewer auto-rejects, the model-facing denial text is the product's built-in "the user rejected tool …" message (owned by `dsh-tools`). The authoritative decision is in the session audit events (`approval/asked` + `approval/decided`), the host log, and the in-chat `approve-for-me-review` rows.
- The review rows ride the known `command/run` event vocabulary (see In-conversation UI). If the plugin is uninstalled, old rows render as generic command cards showing the raw JSON payload — harmless, and they disappear with the session history.
- The preset table override restates the shipped table; if a `dsh-base` upgrade changes the base presets, this bundle's `cordis.patch.yml` must be kept in sync.
- Reviewer calls are not serialized across concurrent asks (each ask is one independent call).
- The reviewer is a single LLM call without its own tool use (codex's read-only investigation tools are not replicated).
- High `reasoningEffort` reviewers (e.g. `max`) spend output tokens on thinking first. The reviewer runs with a 4096-token output budget so a complex verdict still fits after deep reasoning; a tighter cap produced empty completions ("model produced no visible output") on complex asks.
- Icons for the two Approve For Me entries inside the permission mode *menus* and the settings *nav row* have no first-class slot channel (the glyph map lives in shipped `dsh-client-ui-conversation` code and `settings.section` has no icon option). The bundle injects them through a text-matched DOM enhancement (shield icon) plus a CSS rule for the composer's current-mode pill; both degrade silently to the product's own glyphs if the product DOM changes.
- Dependencies: the client half resolves `@deepseek-ai/dsh-client-ui-primitives` and `@deepseek-ai/dsh-client-runtime/client` through the shell's module table (the same path the shipped UI packages use).

## Attribution

The reviewer policy text is adapted from OpenAI Codex's guardian implementation (`codex-rs/core/src/guardian/policy_template.md` and `policy.md`).
