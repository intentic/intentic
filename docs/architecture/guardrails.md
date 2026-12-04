# Guardrails

The guardrail posture decides what the sandbox does wherever it would otherwise stop and wait for a person: one switch between Comfort and Secure, an answer per use case, and an answer per item (one secret, one device, one connection, one provider).

```dag
{ "title": "How a gate gets its answer", "direction": "LR",
  "nodes": [{ "id": "floor", "label": "Floor", "note": "hard rule · person-only steps · named approvers · org pins", "accent": "neutral" },
            { "id": "item", "label": "Item override", "note": "items[\"useCase:item\"]", "accent": "2" },
            { "id": "usecase", "label": "Use case override", "note": "useCases[useCase]", "accent": "2" },
            { "id": "posture", "label": "Posture default", "note": "Comfort or Secure", "accent": "2" },
            { "id": "cap", "label": "Payment cap", "note": "allow above it → queue", "accent": "3" },
            { "id": "legacy", "label": "Legacy rule", "note": "settings.json, tighten only", "accent": "3" },
            { "id": "outside", "label": "Outside content", "note": "risky three, no looser than outside.risky", "accent": "3" }],
  "edges": [{ "from": "floor", "to": "item" }, { "from": "item", "to": "usecase", "dashed": true }, { "from": "usecase", "to": "posture", "dashed": true },
            { "from": "posture", "to": "cap" }, { "from": "cap", "to": "legacy" }, { "from": "legacy", "to": "outside" }] }
```

## Why

2026-12-02: the owner's sandbox kept stopping overnight on cards nobody answered: secret host-guard cards, "Run this on rog?" device cards, "Start a subagent?" holds after outside content, questions asked before night hours began. Two narrow switches had been added that day (a sandbox-wide secret host mode, and a per-device `runUnasked` scope). This model generalises them into one: **Comfort by default**, so nothing waits for a person; **one switch to Secure**; and **an answer per use case and per item**, the way secrets already had one switch plus a list per secret. Existing and new sandboxes start in Comfort.

(2026-12-02) Every gate that would stop for a person reads it, after its own floor. What it replaced (settings.json's
`commandJudge`, `projectInstalls`, `proceedWithoutAsking`, the stranger `admission` keys and `actionRules["agents.spawn"]`,
the Secrets view's host mode, a device's `runUnasked` scope, a wallet's `autoApproveUnderUsd`) was removed and is read
for no decision rather than carried over, since an agent could have written any of it.

## Answers

Every use case resolves to one of four answers, loosest first:

| Answer | What happens |
| --- | --- |
| `allow` | It runs, recorded wherever its gate already records (the safety log, the audit trail). |
| `queue` | It does not run now, and the turn does not wait. The call answers at once that it is queued for the owner, and the agent carries on with other work or ends its turn. What waits is a need with no clock ([needs.md](needs.md), kind `queued`), and the owner's later yes wakes the conversation to make the call again. Where a gate has no live turn to queue from, as for an unattended turn's outward action, queue is the approvals queue. |
| `ask` | A card, and the turn waits for the answer: what every gate did before. |
| `never` | Refused. |

Not every use case takes every answer: a gate that cannot hold a call for later takes no `queue`, and one whose card is
the only safe answer short of running takes no `never`. The use cases, which answers each takes and each posture's
default are [`schemas/guardrails.ts`](../../_shared/sandbox-contract/src/schemas/guardrails.ts) and
[`resolve.ts`](../../_shared/sandbox-contract/src/policy/guardrails/resolve.ts).

### How a gate queues

(2026-12-02) A queued call used to raise the gate's permission card and answer at once. A permission card cannot outlive
its turn, so the turn's close held the turn open until the card settled, and an overnight turn finished its work and
then sat waiting on it; freezing the card as the turn ended would instead have left the owner nothing to approve. So a
queued call raises a need, nothing it leaves holds the turn's close, and the need outlives the turn and a restart. The owner's yes wakes the conversation to
make exactly the same call again whatever `continueWhenNeedMet` says, since a conversation left asleep would never hear
it, and is spent on that one call: the key covers everything that runs, not only what reads as the call (a device
command's folder and environment, every byte of a request's body, a payment's price), so nothing else rides on the yes.
Every gate that queues goes through [`queued-asks.ts`](../../_sandbox/sandbox/src/guard/queue/queued-asks.ts).

## Resolution

The resolver is pure and lives in the contract ([`policy/guardrails/resolve.ts`](../../_shared/sandbox-contract/src/policy/guardrails/resolve.ts) `resolveGuardrail`), so the daemon's gates, its routes and the editor cannot disagree about it. It answers with the rule and where the rule came from (`item`, `useCase`, `posture`, `cap`, `legacy` or `outside`), so a card or a log line can say why. Strongest first:

1. **The floor.** It is outside this model and nothing in it is configurable: the hard rule (wiping a block device, deleting under `/history`, wiping a disk or a home folder on a device), steps only a person can do (pasting a value, an OAuth sign-in, a one-time password or passkey), a credential gated to a named approver, and a device's own switches. Each gate checks its own floor before it asks for the posture's answer. An organisation's pins are not a gate's floor but part of the document itself ("Organisation pins and the public-office preset" below).
2. **The owner's answer for the item**, `items["<useCase>:<item>"]`. An outward action `<provider>.<type>` falls back to `<provider>.*`.
3. **The owner's answer for the use case**, `useCases[useCase]`.
4. **The posture's default**, Comfort's or Secure's, per use case in `resolve.ts`.

Then:

- **A payment** that would be allowed is queued when it is above `paymentCapUsd`, or when the gate gives no amount.
- **A legacy rule**, read from a file the agent can write (per-provider `actionRules` keys in settings.json, and `admission` keys for the owner's own sources: schedule, event, listener, workspace, workflow), can only make the answer stricter, never looser. The workspace is agent-writable, so a looser value there proves nothing about the owner.
- **In a tainted turn** (one that has taken in outside content: [`turn-taint.ts`](../../_sandbox/sandbox/src/guard/turn-taint.ts)), the risky three answer no looser than `outside.risky`. A turn that continues a tainted one without a person's own words (a background job's or a watch's wake, a child's report, a re-run) is born tainted, since its session still holds what the last turn took in (`carriedTaintSource`, [`turn-safety.ts`](../../_sandbox/sandbox/src/agent/run/turn/turn-safety.ts) `bornTaint`). A subagent a tainted turn spawns, sends to or answers starts tainted too, its source named as relayed by its parent ([`child-gates.ts`](../../_sandbox/sandbox/src/agent/subagents/child-gates.ts) `parentTaint`). What a conversation carries between turns is held in memory, so a daemon restart clears it. The risky three are a secret sent off its host list or where its destination cannot be read, an outward action, and a delete on an owner's computer. Under Comfort, that means a tainted turn queues them and everything else goes ahead.

The answers a person gives for one conversation (its `proceed` override, "Allow everything in this conversation", the auto-approve mark) still apply on top of all of this, since a person gave them. The `proceed` and auto-approve routes take no panel process, agent token or extension token, so code an agent wrote cannot set either.

Settings the owner makes for one item elsewhere stay where they are (a secret's host list, a connection's method and path
rules, a gated credential's named approvers, a device's scopes): the guardrails decide only what happens where one of
them would ask.

## Where the document lives

`guardrails.json` is under the auth root ([`guardrails-store.ts`](../../_sandbox/sandbox/src/guardrails/guardrails-store.ts)),
not in the agent-writable `.intentic/config/`, since a turn must not loosen what it stops for. The auth root is still
within reach of an agent running as root, so the running daemon answers from what it read at start and wrote since, and
writes that back over a changed file. A file changed while the daemon is down is read as it is at the next start, so
deleting it then reads as Comfort, which an agent that can restart the sandbox can reach. A file that is there but
cannot be read reads as Secure, the stricter reading, and so does every gate until the first read lands; an export
carries the file, because a Secure sandbox left without it would arrive in Comfort. Only the owner or Full access
writes it: no panel process, agent token or extension token reaches a write.

## Organisation pins and the public-office preset

The public-office preset ([`compliance/preset.ts`](../../_sandbox/sandbox/src/compliance/preset.ts)) and an organisation's pins on it ([`compliance/org-pins.ts`](../../_sandbox/sandbox/src/compliance/org-pins.ts), [organisations.md](organisations.md)) hold three of their items through this document, each under the id it had as a setting, since an applied preset, a pin's drift record and the page's words are filed under it:

| Preset item | Group | Use case | What the preset writes |
| --- | --- | --- | --- |
| `actionRules.agents.spawn` | actions | `agents.spawnAfterOutside` | ask |
| `admission.strangers` | admission | `outside.strangers` | ask (one item for what was `admission.webchat`, `admission.issues` and `admission.contact`) |
| `commandJudge` | judge | `sandbox.commands` | ask, the judge on |

An item reads the use case at its loosest anywhere (its own answer, the posture's, or any item override for it) and is written as a floor under all of them: the use case and every looser item override are raised to it, and nothing already stricter moves ([`guardrail-items.ts`](../../_sandbox/sandbox/src/compliance/guardrail-items.ts)). Applying the preset writes the document through `services.guardrails.update`. A pin is applied to every read instead (the service's `pins`), so the stored file keeps the owner's own values and the gates never see one looser than the pin; what a read found looser is on the audit trail once (`org.pins.held`, target `guardrails.json`). A save through the guardrails routes that would undo a pin is refused with 403, naming the pinned items, as the settings and privacy routes refuse theirs. A pinned `actions` group used to hold every subagent spawn through settings.json; it now holds a spawn after outside content, the only one the guardrails decide.

## Gates on the guardrails

Each gate checks its own floor first, then asks `services.guardrails` (2026-12-02). Three of them hold choices the use
cases do not show. With `sandbox.commands` at ask and no verdict from the safety judge (no model chosen for it, or
none of its models answered), a flagged command asks instead of running unjudged, and a runtime that cannot ask refuses
it ([`command-guard.ts`](../../_sandbox/sandbox/src/guard/command-guard.ts) `judgedOrAsked`, 2026-12-04); an
unreachable judge used to let it run, an outage an agent could cause itself. A secret's host list kept in a computer's
keyring still asks whatever the guardrails say, since it is that computer's to change. And what only reads, or a
gateway request no declaration names (`api.call`), is not an outward action, so Secure never holds a bot reading its
own channel; a declaration's `unruled: "hold"` stood in for an owner who had written no rule, and is no longer read now
that the posture answers for them.

## What agents are told, and what they may propose

(2026-12-02) Every turn is told which posture is in force, in its stable prompt ([`guidance.ts`](../../_sandbox/sandbox/src/agent/prompt/guidance.ts) `guardrails`): under Comfort not to stop for a go-ahead and that its proposals are usually applied at once, under Secure that what a gate would ask about waits on a card, and under both that a queued call did not run and waits for the owner as a need, so carry on or end the turn, never route around it, and make the exact same call again when woken after a yes, and that only the owner changes the guardrails. The read-only `guardrails` command prints every use case's answer and where it came from; it has no write subcommand, and the agent token reaches no write.

- `agents.questions` decides whether a turn is told to proceed without asking ([`proceed.ts`](../../_sandbox/sandbox/src/agent/run/decide/proceed.ts)). A conversation's own answer, or the nearest one up the conversations that started it, still wins, and night hours still decide while they are in force.
- `capabilities.proposals` allowed answers an agent's `environment`, `automation` and `instruction` needs as a person's Approve would, recorded as the guardrails' yes ([needs.md](needs.md), the person's side). A tool approved this way is rebuilt in once no agent is mid-turn where `sandbox.restart` is allowed too, else at the owner's Rebuild press. A proposal from a tainted turn still gets its card, and so does one that any tainted turn asked for before (the need is stamped `outside` as it is asked, [`unasked.ts`](../../_sandbox/sandbox/src/needs/unasked.ts)): each of the three outlives its turn (a build step run as root, unattended work, words every later conversation is told), so one planted by outside content would persist past it.
- `capabilities.extensions` allowed approves a pending workspace extension's declared powers and a Claude Code hook set into the same ledgers as the owner's press, with `by: "guardrails"`, listed under Sandbox-wide permissions to take back. A hook set the owner dismissed, or took back, is never approved this way. Three extensions wait for the press under Comfort too, their processes stopped ([`unasked-extensions.ts`](../../_sandbox/sandbox/src/extensions/unasked-extensions.ts)): one that declares a daemon route, since the manifest is the agent's to write; every one found while a running turn has taken in outside content; and one the owner took back. The last two are held in `extension-holds.json` under the history root ([`extension-approvals.ts`](../../_sandbox/sandbox/src/capabilities/extension-inventory/extension-approvals.ts)), so the hold outlives the turn. Asked, pending extensions' processes are stopped and both wait for the press. Checkout hooks are outside it.
