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

2026-12-02: the owner's sandbox kept stopping overnight on cards nobody answered: secret host-guard cards, "Run this on rog?" device cards, "Start a subagent?" holds after outside content, questions asked before night hours began. Two narrow switches had been added that day (a sandbox-wide secret host mode, and a per-device `runUnasked` scope). This model generalises them into one: **Comfort by default**, so nothing waits for a person; **one switch to Secure**; and **an answer per use case and per item**, the way secrets already had one switch plus a list per secret. Existing and new sandboxes start in Comfort. The per-key settings it replaces are not carried over (below).

(2026-12-02) Every gate below reads it, and the settings it replaced are gone (the end of "Use cases").

## Answers

Every use case resolves to one of four answers, loosest first:

| Answer | What happens |
| --- | --- |
| `allow` | It runs, recorded wherever its gate already records (the safety log, the audit trail). |
| `queue` | It does not run now, and the turn does not wait. The call answers at once that it is queued for the owner, and the agent carries on with other work. The card stays up with no clock, and the owner's later yes wakes the conversation to make the call again (device commands already work this way: [`held-asks.ts`](../../_sandbox/sandbox/src/guard/held-asks.ts)). Where a gate has no card, as for an unattended turn's outward action, queue is the approvals queue. |
| `ask` | A card, and the turn waits for the answer: what every gate did before. |
| `never` | Refused. |

### How a gate queues

[`queued-asks.ts`](../../_sandbox/sandbox/src/guard/queue/queued-asks.ts) is the one way a gate queues a call: `createQueuedAsks<Answer>()`, then `queue(call, card)`. The gate raises its card exactly as it would to ask, with `queued: true` on the card, but the call waits on it only for a moment (`QUEUE_GRACE_MS`, long enough for a standing yes such as "Allow everything in this conversation" to be the call's own) and then answers with `queuedWords(…)`: queued for the owner, nothing ran, do not retry it now or another way, carry on with other work. The card is held as [`held-asks.ts`](../../_sandbox/sandbox/src/guard/held-asks.ts) holds a card a call stopped waiting on: no clock ends it, the same call again answers queued again with no second card, and the owner's yes is kept for that exact call and wakes the conversation to make it again ([`held-cards.ts`](../../_sandbox/sandbox/src/guard/held-cards.ts)). A permission card cannot outlive its turn (the transcript freezes it when the turn ends), so the turn's close holds for a queued card as it does for any held one. The card log writes `card: permission queued for the owner` and `queued: true` on every line about it, and the safety log records `outcome: "queued"`, which stays `queued` once the owner's answer is written beside it.

Not every use case takes every answer: a gate that cannot hold a call for later takes no `queue`, and one whose card is the only safe answer short of running takes no `never`. The table of which answers each use case takes is `GUARDRAIL_ALLOWED_RULES` in [`schemas/guardrails.ts`](../../_shared/sandbox-contract/src/schemas/guardrails.ts). The routes refuse an override its use case does not take, and so does the stored document's schema.

## Resolution

The resolver is pure and lives in the contract ([`policy/guardrails/resolve.ts`](../../_shared/sandbox-contract/src/policy/guardrails/resolve.ts) `resolveGuardrail`), so the daemon's gates, its routes and the editor cannot disagree about it. It answers with the rule and where the rule came from (`item`, `useCase`, `posture`, `cap`, `legacy` or `outside`), so a card or a log line can say why. Strongest first:

1. **The floor.** It is outside this model and nothing in it is configurable: the hard rule (wiping a block device, deleting under `/history`, wiping a disk or a home folder on a device), steps only a person can do (pasting a value, an OAuth sign-in, a one-time password or passkey), a credential gated to a named approver, and a device's own switches. Each gate checks its own floor before it asks for the posture's answer. An organisation's pins are not a gate's floor but part of the document itself ("Organisation pins and the public-office preset" below).
2. **The owner's answer for the item**, `items["<useCase>:<item>"]`. An outward action `<provider>.<type>` falls back to `<provider>.*`.
3. **The owner's answer for the use case**, `useCases[useCase]`.
4. **The posture's default** (the table below).

Then:

- **A payment** that would be allowed is queued when it is above `paymentCapUsd`, or when the gate gives no amount.
- **A legacy rule**, read from a file the agent can write (per-provider `actionRules` keys in settings.json, and `admission` keys for the owner's own sources: schedule, event, listener, workspace, workflow), can only make the answer stricter, never looser. The workspace is agent-writable, so a looser value there proves nothing about the owner.
- **In a tainted turn** (one that has taken in outside content: [`turn-taint.ts`](../../_sandbox/sandbox/src/guard/turn-taint.ts)), the risky three answer no looser than `outside.risky`. A turn that continues a tainted one without a person's own words (a background job's or a watch's wake, a child's report, a re-run) is born tainted, since its session still holds what the last turn took in (`carriedTaintSource`, [`turn-safety.ts`](../../_sandbox/sandbox/src/agent/run/turn/turn-safety.ts) `bornTaint`). A subagent a tainted turn spawns, sends to or answers starts tainted too, its source named as relayed by its parent ([`child-gates.ts`](../../_sandbox/sandbox/src/agent/subagents/child-gates.ts) `parentTaint`). What a conversation carries between turns is held in memory, so a daemon restart clears it. The risky three are a secret sent off its host list or where its destination cannot be read, an outward action, and a delete on an owner's computer. Under Comfort, that means a tainted turn queues them and everything else goes ahead.

The answers a person gives for one conversation (its `proceed` override, "Allow everything in this conversation", the auto-approve mark) still apply on top of all of this, since a person gave them. The `proceed` and auto-approve routes take no panel process, agent token or extension token, so code an agent wrote cannot set either.

## Use cases

| Use case | What it governs | Comfort | Secure | Per item |
| --- | --- | --- | --- | --- |
| `sandbox.commands` | the safety judge over flagged sandbox commands | allow | ask | — |
| `sandbox.installs` | project package installs | allow | ask | — |
| `devices.commands` | commands, app launches and typed text on the owner's computers | allow | ask | device |
| `devices.admin` | running as administrator, where the device's own `admin` switch is on | allow | ask | device |
| `secrets.newHost` | a host-guarded secret going off its list, or where its destination cannot be read | allow (every guard reads as off, lists kept) | ask | secret |
| `connectors.requests` | credential-gateway method and path rules that say "ask" | allow | ask | connection |
| `agents.spawnAfterOutside` | a subagent spawned, sent to, answered or failed over after outside content | allow | ask | provider |
| `outward.actions` | declared outward actions: messages as the owner, posts, extension actions | allow | queue | `<provider>.<type>` or `<provider>.*` |
| `outside.strangers` | sessions strangers start (web chat, issues, contact) | allow | ask | — |
| `outside.risky` | the risky three, in a tainted turn only | queue | ask | — |
| `agents.questions` | an agent stopping to propose or ask for a go-ahead | allow | ask | — |
| `sandbox.restart` | restarting this sandbox, which stops other conversations' turns | allow (turns resume) | ask | — |
| `capabilities.proposals` | environment, automation and AGENTS.md instruction needs | allow (applied without a card, logged, undoable) | ask | — |
| `capabilities.extensions` | a workspace extension's declared powers, Claude Code hook sets | allow | ask | — |
| `capabilities.deviceDefaults` | the switches pre-ticked when a new computer connects | allow (pre-ticked) | ask (off) | — |
| `payments` | payments | allow up to the cap, queue above it | ask | — |

Settings the owner makes for one item elsewhere stay where they are: a secret's host list, a per-provider `actionRules` key, a connection's method and path rules, a gated credential's named approvers, a device's scopes. The table only decides what happens where one of them would ask.

What this replaces is removed, read for no decision and not carried over into the guardrails, since an agent could have written any of it:

- settings.json `commandJudge`, `projectInstalls`, `proceedWithoutAsking`, `admission.webchat`, `admission.issues`, `admission.contact` and `actionRules["agents.spawn"]` (with `agents.spawn.<provider>`): gone from the schema, and dropped from a stored file or a definition's settings table by settings.json's conversions ([`settings-history.ts`](../../_shared/sandbox-contract/src/schemas/settings-history.ts)), which also keep the names from being reused.
- The auth root's secret host mode (`secret-host-mode.json`, the Secrets view's "every secret" switch): no store, route or field any more. A file an older build left is never read, and is left where it is.
- A device's `runUnasked` scope: gone from the capability card's scopes and from the grant pushed to the device; a card or grant that still names it parses, and the key is ignored.
- A wallet's `autoApproveUnderUsd`: dropped from the stored card by capabilities.json's conversions ([`capabilities-store.ts`](../../_sandbox/sandbox/src/capabilities/capabilities-store.ts)); `paymentCapUsd` replaces it.

## Storage and routes

One document, `guardrails.json` under the auth root, mode 0600 ([`guardrails-store.ts`](../../_sandbox/sandbox/src/guardrails/guardrails-store.ts)): the posture, the use-case and item overrides, and the payment cap as a decimal string (default `"10"`). It lives off `.intentic/config/`, which is agent-writable, since a turn must not loosen what it stops for. The auth root is still reachable to an agent running as root ([organisations.md](organisations.md) says the same of the organisation's policy), so the daemon does not take a changed file in while it runs: the service holds the document it read as it started and each write through the routes, and a later read that finds the file edited, emptied, unreadable or deleted is answered from what it holds, which it writes back and logs. A file changed while the daemon is down is read as it is at the next start: deleting it then reads as Comfort, the default, which an agent that can restart the sandbox can reach. A missing file reads as Comfort with no overrides. A file that is there but cannot be read reads as Secure with no overrides, the stricter reading, and the routes say so (`unreadable`). The owner's next save sets the unreadable file aside as `guardrails.json.corrupt` and starts again from that stricter reading. An export carries the file (`carry` in [`auth-state.ts`](../../_shared/sandbox-contract/src/state/auth-state.ts)), because a Secure sandbox left without it would arrive in Comfort.

The routes ([`guardrails.contract.ts`](../../_shared/sandbox-contract/src/contracts/guardrails.contract.ts)) read the document together with what every use case answers now, and write the posture, the payment cap, one use case's answer or one item's. Every write answers the whole view again. Only the owner or Full access reaches a write: no panel process, no agent token, no extension's token (the route's `extension: false`, refused in [`grants.ts`](../../_sandbox/sandbox/src/auth/grants.ts), as on the safety policy, settings, secret gates, the needs answers and the approve routes), and no member given only a part of the sandbox such as Secrets. The agent's token reaches the read. Each write is on the audit trail, and an organisation that locks the Agent section locks these writes too.

Gates read the posture through `services.guardrails` ([`guardrails-service.ts`](../../_sandbox/sandbox/src/guardrails/guardrails-service.ts)). `rule(useCase, query)` answers synchronously from a snapshot. That snapshot is read as the daemon starts, replaced by every write the moment it lands, and read again once it is a minute old (or when a route or a turn asks), so a gate on a hot path never waits on a file. Until the first read lands, `rule` answers from the stricter reading. `resolve` gives the same answer for a gate that can wait for that first read. Every read passes through the organisation's pins, if any (below).

## Organisation pins and the public-office preset

The public-office preset ([`compliance/preset.ts`](../../_sandbox/sandbox/src/compliance/preset.ts)) and an organisation's pins on it ([`compliance/org-pins.ts`](../../_sandbox/sandbox/src/compliance/org-pins.ts), [organisations.md](organisations.md)) hold three of their items through this document, each under the id it had as a setting, since an applied preset, a pin's drift record and the page's words are filed under it:

| Preset item | Group | Use case | What the preset writes |
| --- | --- | --- | --- |
| `actionRules.agents.spawn` | actions | `agents.spawnAfterOutside` | ask |
| `admission.strangers` | admission | `outside.strangers` | ask (one item for what was `admission.webchat`, `admission.issues` and `admission.contact`) |
| `commandJudge` | judge | `sandbox.commands` | ask, the judge on |

An item reads the use case at its loosest anywhere (its own answer, the posture's, or any item override for it) and is written as a floor under all of them: the use case and every looser item override are raised to it, and nothing already stricter moves ([`guardrail-items.ts`](../../_sandbox/sandbox/src/compliance/guardrail-items.ts)). Applying the preset writes the document through `services.guardrails.update`. A pin is applied to every read instead (the service's `pins`), so the stored file keeps the owner's own values and the gates never see one looser than the pin; what a read found looser is on the audit trail once (`org.pins.held`, target `guardrails.json`). A save through the guardrails routes that would undo a pin is refused with 403, naming the pinned items, as the settings and privacy routes refuse theirs. A pinned `actions` group used to hold every subagent spawn through settings.json; it now holds a spawn after outside content, the only one the guardrails decide.

## Gates on the guardrails

Each gate checks its own floor first, then asks `services.guardrails` (2026-12-02):

- `sandbox.commands`: the safety judge's mode for a turn is snapshotted from it as the turn is planned ([`turn-safety.ts`](../../_sandbox/sandbox/src/agent/run/turn/turn-safety.ts), [`guardrail-gates.ts`](../../_sandbox/sandbox/src/guardrails/guardrail-gates.ts) `judgeModeOf`: allow is off, ask is on), and a device command's judge reads the same answer. The hard rule asks at both. With the judge on and no model chosen for it, a flagged command asks instead of running unjudged ([`command-guard.ts`](../../_sandbox/sandbox/src/guard/command-guard.ts) `unjudgedVerdict`); a judge that is chosen but cannot be reached still lets it run, as before.
- `sandbox.installs`: the project-install rule, snapshotted with it (`installModeOf`: allow is automatic, ask asks first, never refuses).
- `devices.commands` and `devices.admin`, per computer by its capability card ([`host-command-guard.ts`](../../_sandbox/sandbox/src/hosts/host-command-guard.ts)): asked only where the judge or the device's delete rule would card the call. The device door's `devices run` and `devices exec`, and the runs started from a computer's Run view, pass the same gate with their program and arguments ([`device-door.routes.ts`](../../_sandbox/sandbox/src/hosts/device-door.routes.ts)). Allowed, it runs and the safety log says which use case let it and where its answer came from. The floor stays: wiping a disk or a home folder asks every time, a device's own switch ("Run destructive commands", "Run commands as administrator") still refuses, and the judge's refusal stands. In a tainted turn a delete there (the device's hard-rule classes) is one of the risky three, which Comfort queues.
- `secrets.newHost`, per secret ([`host-guard-gate.ts`](../../_sandbox/sandbox/src/secrets/gates/host-guard-gate.ts)): asked only for a use that sends a host-guarded secret off its list, or somewhere its text does not show. Allowed, the secret goes as if its guard were off; queued, the card goes up and the call answers at once; never refuses. Each guard and list stays as the owner stored it, so Secure, an item set to ask, and a tainted turn (no looser than `outside.risky`) all find it. A list kept in a computer's keyring still asks whatever the guardrails say, since it is that computer's to change. The credential gateway reads the same answer for a host off a connection's guard: allowed, it attaches the credential, and otherwise it refuses, having no card of its own. The safety judge's facts and the compliance report read the guards as a turn with no outside content meets them (`hostGuardsInForce`). `secrets gates` and `secrets hosts` print the answer per secret, and the agent's `secrets hosts NAME off` (or `add`) raises no card where the guardrails already let that secret go. The Secrets view's mode over every guard, which this use case replaced, is gone.
- `connectors.requests`, per connection ([`broker-gateway.ts`](../../_sandbox/sandbox/src/capabilities/broker/broker-gateway.ts)): a method and path rule that says ask lets the request through where allowed, and is the card where asked. A rule that says allow or deny is the connection's own, and the guardrails do not move it.
- `agents.spawnAfterOutside`, per provider ([`child-gates.ts`](../../_sandbox/sandbox/src/agent/subagents/child-gates.ts)): read at every supervisor move (spawn, send, answer, fallback, rehome), and only once the parent's turn has taken in outside content. Allowed, the move goes; asked, it is held on a card in the parent's turn; never refuses it. settings.json `actionRules["agents.spawn"]` is no longer read.
- `outward.actions`, per `<provider>.<type>`, then `<provider>.*` ([`outbound-guard.ts`](../../_sandbox/sandbox/src/guard/outbound-guard.ts) `createOutwardGate`, one per daemon, since it holds the cards calls left up): the command guard asks it about an extension tool's declared command, the credential gateway about a declared request, the messages door about an agent's message to a contact (a drop sent as a message included), and the outward-action door about what an extension's backend carries out. A settings.json `actionRules` key only tightens it: deny is never, hold is queue. In a live turn a queue or an ask raises the card; where none can go up (no live conversation, a runtime that cannot wait on an ask, the backend's door) it is the approvals queue, as a hold always was. What only reads, and a gateway request no declaration names (`api.call`), are not outward actions: only a settings.json rule written for them holds them, so Secure never holds a bot reading its own channel. A declaration's `unruled: "hold"` is no longer read: it stood in for an owner who had written no rule, and the posture now answers for them, so Comfort sends the mail tools' messages and Secure drafts them for approval.
- `outside.strangers` ([`actions.ts`](../../_sandbox/sandbox/src/guard/actions.ts) `admissionFloorOf`): a session a website visitor, an issue reporter or a sandbox asking to be a contact starts. Allowed, it starts; asked, it is held for a person; never refuses it. settings.json `admission.webchat`, `admission.issues` and `admission.contact` are no longer read; the owner's own sources keep their `admission` key. Such a session is tainted from its first word, since its wake is outside content, so the risky three in it answer no looser than `outside.risky`.
- `payments` ([`payment-offer.ts`](../../_sandbox/sandbox/src/wallet/payment-offer.ts)): allowed, a payment up to `paymentCapUsd` (one equal to it included) is paid with no card and one above it is queued; queue queues every payment; ask raises the offer card and waits; never refuses. An allowed payment to a host off the wallet's allow list, or to one no list can name, is queued too. A turn that took in outside content, and a payment no live turn vouches for, are asked at least, as the auto-approve band this replaced was suspended for them. The wallet's per-payment ceiling, daily cap and deny list stay the floor, and its `autoApproveUnderUsd` is no longer read.
- `sandbox.restart` ([`host-restart-guard.ts`](../../_sandbox/sandbox/src/hosts/host-restart-guard.ts)): allowed, a restart that would stop other work goes ahead with no card, even with nobody in the caller's turn, and the next boot is asked to resume the turns it cuts ([`restart-resume.ts`](../../_sandbox/sandbox/src/system/restart-resume.ts)) whatever `autoResumeOnRestart` says. The device's "Manage sandboxes" switch stays the floor.

## What agents are told, and what they may propose

(2026-12-02) Every turn is told which posture is in force, in its stable prompt ([`guidance.ts`](../../_sandbox/sandbox/src/agent/prompt/guidance.ts) `guardrails`): under Comfort not to stop for a go-ahead and that its proposals are usually applied at once, under Secure that what a gate would ask about waits on a card, and under both that a queued call did not run, so carry on and never route around it, and that only the owner changes the guardrails. The read-only `guardrails` command prints every use case's answer and where it came from; it has no write subcommand, and the agent token reaches no write.

- `agents.questions` decides whether a turn is told to proceed without asking ([`proceed.ts`](../../_sandbox/sandbox/src/agent/run/decide/proceed.ts)). A conversation's own answer, or the nearest one up the conversations that started it, still wins, and night hours still decide while they are in force.
- `capabilities.proposals` allowed answers an agent's `environment`, `automation` and `instruction` needs as a person's Approve would, recorded as the guardrails' yes ([needs.md](needs.md), the person's side). A tool approved this way is rebuilt in once no agent is mid-turn where `sandbox.restart` is allowed too, else at the owner's Rebuild press. A proposal from a tainted turn still gets its card, and so does one that any tainted turn asked for before (the need is stamped `outside` as it is asked, [`unasked.ts`](../../_sandbox/sandbox/src/needs/unasked.ts)): each of the three outlives its turn (a build step run as root, unattended work, words every later conversation is told), so one planted by outside content would persist past it.
- `capabilities.extensions` allowed approves a pending workspace extension's declared powers and a Claude Code hook set into the same ledgers as the owner's press, with `by: "guardrails"`, listed under Sandbox-wide permissions to take back. A hook set the owner dismissed, or took back, is never approved this way. Three extensions wait for the press under Comfort too, their processes stopped ([`unasked-extensions.ts`](../../_sandbox/sandbox/src/extensions/unasked-extensions.ts)): one that declares a daemon route, since the manifest is the agent's to write; every one found while a running turn has taken in outside content; and one the owner took back. The last two are held in `extension-holds.json` under the history root ([`extension-approvals.ts`](../../_sandbox/sandbox/src/capabilities/extension-inventory/extension-approvals.ts)), so the hold outlives the turn. Asked, pending extensions' processes are stopped and both wait for the press. Checkout hooks are outside it.
