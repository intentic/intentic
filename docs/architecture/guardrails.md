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
| `ask` | The same need, drawn as the gate's card, and the call waits for the answer. One not answered while the call can wait says it still waits, and from there it is as queued. |
| `never` | Refused. |

Not every use case takes every answer: a gate that cannot hold a call for later takes no `queue`, and one whose card is
the only safe answer short of running takes no `never`. The use cases, which answers each takes and each posture's
default are [`schemas/guardrails.ts`](../../_shared/sandbox-contract/src/schemas/guardrails.ts) and
[`resolve.ts`](../../_shared/sandbox-contract/src/policy/guardrails/resolve.ts).

### Asking a person

(2026-12-21) A command, a project install, a device command, a sandbox restart, a secret's host guard and its loosening, a
credential's release, an outward action, a gateway rule, a payment, a card purchase and a sandbox made, moved or taken away
all ask through [`ask-person.ts`](../../_sandbox/sandbox/src/guard/ask-person.ts) `askPerson`. A gate says what it judges
(its floor) and how its question reads; the pipeline owns the rest, in one order:

1. The call's live turn, where a question can go up.
2. What stands for exactly this call: its need, still waiting, its unspent yes, or its no.
3. The gate's floor: nothing to ask, a refusal of its own, or the question.
4. The owner's guardrail. `ask` and `queue` both raise a need and differ only in how long the call holds for the answer:
   as long as it may wait (45 seconds for a device call, a CLI's call while its connection is open, none more than 9
   minutes, which is under Claude Code's 10-minute hook limit), or not at all. An `ask` is drawn as the gate's card, a `queue` as the queued call.
5. The answer, in one set of sentences ([`ask-words.ts`](../../_sandbox/sandbox/src/guard/ask-words.ts)): to the call, or as
   the wake that follows a yes, or a no with a note, given after nobody was waiting.

What stands comes before the guardrail because it is a person's answer to this very call, or a question already in front of
them. Two changes the owner makes in between win over it. A guardrail that lets the call through by now (it was loosened, or
their own message started a turn with no outside content in it) closes the need first and lets the call go once: until
2026-12-21 outward actions, secrets and payments read the guardrail first and left the need up, so a mail queued in one turn
and sent unasked in the next went out again when its need was answered. A guardrail set to `never` refuses a call whose yes
was given before and not used, and the yes is spent, so lifting `never` later does not bring it back.

The need waits with no clock, across the turn's end and a restart, and the yes is spent on one call: the key covers
everything that runs, not only what reads as the call (a device command's folder and environment, every byte of a request's
body, a payment's price), so nothing else rides on it. What was asked and the yes to it are kept in the approvals ledger on
the history volume ([`approval-decisions.ts`](../../_sandbox/sandbox/src/approvals/approval-decisions.ts) `gateYeses`), and
the gate asks the ledger: `needs.json` is a workspace file every turn can write, so a need that only reads allowed runs
nothing, and one whose call was changed after it was asked takes no yes. A yes nobody was holding for wakes the conversation
to make exactly the same call again whatever `continueWhenNeedMet` says, since a conversation left asleep would never hear
it. The need half of an ask is [`queued-asks.ts`](../../_sandbox/sandbox/src/guard/queue/queued-asks.ts); its lifecycle, its
card and who hears of it are in [needs.md](needs.md).

Who may answer an ask drawn as a card is read off the card itself
([`answerers.ts`](../../_sandbox/sandbox/src/guard/answerers.ts)), before and after a restart, so a payment's, a purchase's
and a loosened guard's stay the owner's alone. A question nobody has answered waits whoever started the turn; it is refused
only where no live turn can carry it. The cases every gate must pass are `personGateCases` and `queuedGateCases` in
[`person-gate.testing.ts`](../../_sandbox/sandbox/src/guard/person-gate.testing.ts). A held subagent move still raises its own
card ([`child-gates.ts`](../../_sandbox/sandbox/src/agent/subagents/child-gates.ts)), since no call waits on it, and a
command in a turn this sandbox runs for another is asked about in that turn's own stream, where the other sandbox answers it.

(2026-12-02) A queued call first raised the gate's permission card and answered at once. A card could not outlive its turn,
so the turn's close held the turn open until the card settled, and an overnight turn finished its work and then sat waiting
on it. Queued calls became needs then, asked ones on 2026-12-21.

## Resolution

The resolver is pure and lives in the contract ([`policy/guardrails/resolve.ts`](../../_shared/sandbox-contract/src/policy/guardrails/resolve.ts) `resolveGuardrail`), so the daemon's gates, its routes and the editor cannot disagree about it. It answers with the rule and where the rule came from (`item`, `useCase`, `posture`, `cap`, `legacy` or `outside`), so a card or a log line can say why. Strongest first:

1. **The floor.** It is outside this model and nothing in it is configurable: the hard rule (in the sandbox, wiping a real disk, deleting `/` or anything under `/history` but its cache; on a device, wiping a disk or a home folder), steps only a person can do (pasting a value, an OAuth sign-in, a one-time password or passkey), a credential gated to a named approver, and a device's own switches. Each gate checks its own floor before it asks for the posture's answer. (2026-12-22) The sandbox's part asks only about the act itself: `which mkfs.xfs`, and formatting an image file, a loop device or a RAM disk, used to raise a card under Comfort because the text named a formatter. Those still count as flagged, so Secure's judge reads them. An organisation's pins are not a gate's floor but part of the document itself ("Organisation pins and the public-office preset" below).
2. **The owner's answer for the item**, `items["<useCase>:<item>"]`. An outward action `<provider>.<type>` falls back to `<provider>.*`.
3. **The owner's answer for the use case**, `useCases[useCase]`.
4. **The posture's default**, Comfort's or Secure's, per use case in `resolve.ts`.

Then:

- **A payment** that would be allowed is queued when it is above `paymentCapUsd`, or when the gate gives no amount. The wallet's gate then holds it to the platform's signer too ([`payment-offer.ts`](../../_sandbox/sandbox/src/wallet/payment-offer.ts) `paymentRule`, outside the pure resolver since its numbers come from the platform): an allowed payment above what the signer pays without the owner's approval, or to a host off the signer's allow list, is queued with source `cap` or `allow-list`, so the lower of the two caps decides. The daemon reads the signer's numbers through ingress `walletStatus` and keeps them 30 seconds; a signer that answers 428 to a payment the daemon judged unasked has the last word, and the payment is queued all the same. `paymentConversationCapUsd`, where the owner set one, refuses rather than queues a payment that would take one conversation's spend that UTC day over it, asked or not, because a yes is per payment and the cap is about the sum. 2026-12-21: the platform's signer gained a ceiling of its own; read here, a payment above it waits for the owner instead of failing at signing.
- **A card purchase** (`wallet card`, 2026-12-21, [`card-gate.ts`](../../_sandbox/sandbox/src/wallet/cards/card-gate.ts)) reads the same `payments` use case, with its amount where the purchase is in US dollars, but no answer lets one through unasked: `never` refuses, `queue` raises a need (gate `card`), and `allow` and `ask` both raise a `card_offer` in the chat. The platform makes no card without the owner's approval of that exact purchase (rail, merchant host, amount, currency). A purchase in dollars counts against the wallet's daily cap and `paymentConversationCapUsd` together with the day's x402 payments; one in another currency is not counted, since no exchange rate is assumed.
- **A legacy rule**, read from a file the agent can write (per-provider `actionRules` keys in settings.json, and `admission` keys for the owner's own sources: schedule, event, listener, workspace, workflow), can only make the answer stricter, never looser. The workspace is agent-writable, so a looser value there proves nothing about the owner.
- **In a tainted turn** (one that has taken in outside content: [`turn-taint.ts`](../../_sandbox/sandbox/src/guard/turn-taint.ts)), the risky three answer no looser than `outside.risky`. A turn that continues a tainted one without a person's own words (a background job's or a watch's wake, a child's report, a re-run) is born tainted, since its session still holds what the last turn took in (`carriedTaintSource`, [`turn-safety.ts`](../../_sandbox/sandbox/src/agent/run/turn/turn-safety.ts) `bornTaint`). A subagent a tainted turn spawns, sends to or answers starts tainted too, its source named as relayed by its parent ([`child-gates.ts`](../../_sandbox/sandbox/src/agent/subagents/child-gates.ts) `parentTaint`). What a conversation carries between turns is held in memory, so a daemon restart clears it. The risky three are a secret sent off its host list or where its destination cannot be read, an outward action, and a delete on an owner's computer. Under Comfort, that means a tainted turn queues them and everything else goes ahead. One outward action is exempt: an agent's message to the contact whose task the turn works on (`returnsToOrigin`, [`send-guard.ts`](../../_sandbox/sandbox/src/s2s/messages/send-guard.ts)). The task's closing report reaches that contact with no gate, and the task's own opening words tell it to send files back this way, so holding the reply guarded nothing (2026-12-21: every reply from a contact's task queued under Comfort). The owner's rule for `messages.message.send` still answers it.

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

(2026-12-21) The posture also decides whether the Data protection page recommends the preset ([`useRecommends.ts`](../../_editor/web/src/features/sandbox/data-protection/useRecommends.ts)): under Secure its changes lead the page, ticked; under Comfort they are optional, under Advanced and unticked. (2026-12-22) Its list of where data goes follows the same rule: under Secure the office's open questions and transfers outside the EEA are warnings to work through; under Comfort it says who receives what, and those facts are plain ones under Advanced. The preset itself and an organisation's pins are the same under either.

An item reads the use case at its loosest anywhere (its own answer, the posture's, or any item override for it) and is written as a floor under all of them: the use case and every looser item override are raised to it, and nothing already stricter moves ([`guardrail-items.ts`](../../_sandbox/sandbox/src/compliance/guardrail-items.ts)). Applying the preset writes the document through `services.guardrails.update`. A pin is applied to every read instead (the service's `pins`), so the stored file keeps the owner's own values and the gates never see one looser than the pin; what a read found looser is on the audit trail once (`org.pins.held`, target `guardrails.json`). A save through the guardrails routes that would undo a pin is refused with 403, naming the pinned items, as the settings and privacy routes refuse theirs. A pinned `actions` group used to hold every subagent spawn through settings.json; it now holds a spawn after outside content, the only one the guardrails decide.

## The posture and its exceptions, as the editor shows them

(2026-12-19) The posture is one of the three answers a sandbox is made with and that head its Overview: how it runs
(hands-off or hands-on, [`sandbox-mode.ts`](../../_shared/sandbox-contract/src/schemas/sandbox-mode.ts)), how careful it is (this posture), and what it reaches (its
connections). The Create dialog asks the first two on one screen, Comfort preselected; since the guardrails are the new
sandbox's daemon's and it does not answer until it has started, a Secure pick is held in that browser and written the
first time the sandbox answers there ([`heldPosture.ts`](../../_editor/web/src/models/sandbox/guardrails/heldPosture.ts)).

The Guardrails page's Simple side is the posture and one list of its exceptions
([`exceptions.ts`](../../_editor/web/src/models/sandbox/guardrails/exceptions.ts)): every use case or item the owner set
apart, then each live conversation that answers `agents.questions` its own way (its menu's "Proceed without asking",
`proceedWithoutAsking` on its card), then every legacy hold in settings.json (an `actionRules` key held or refused, an
`admission` key held or refused, a question asked while the owner is away kept for them where the guardrails would go with the pick), each
with a Remove that returns it to following the posture. Beside them, a count of the other yeses given to single
conversations (auto-approve, installs, a released secret), with the way to Access ▸ Allowed, which lists and takes them
back. Every use case's own picker is the page's Advanced side. The stored documents did not
merge: `actionRules` and `admission` stay in settings.json, where compliance presets, organisation pins and the outward
gate read them, so the list reads both rather than migrating one into the other.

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

Every turn receives the active posture as a setting in its stable prompt ([`guidance.ts`](../../_sandbox/sandbox/src/agent/prompt/guidance.ts) `guardrails`). Comfort can apply proposals immediately; Secure holds gated actions on a card. A queued call has not run, and only the owner changes the guardrails. The read-only `guardrails` command prints each use case’s answer and its source; the agent token has no write access.

- `agents.questions` decides whether proceeding without questions is an owner setting for the turn ([`proceed.ts`](../../_sandbox/sandbox/src/agent/run/decide/proceed.ts)). A conversation's own answer, or the nearest one up the conversations that started it, still wins, and while the owner is away `agents.nightQuestions` decides instead.
- `agents.nightQuestions` (2026-12-19) decides what such a question gets while the owner is away: allowed (Comfort), the agent goes with its own pick and lists what it decided; queued (Secure), it finishes what does not depend on the answer and ends its turn on the question ([`away.ts`](../../_sandbox/sandbox/src/agent/away/away.ts) `withAwayQuestions`, read by the turn's honoured settings and by the answers that settle a parked question). Its name is from when that was a night with hours; since 2026-12-22 away is nobody having been at the editor for as long as the owner chose, or since they said they were leaving, and the name stays because stored documents carry it. It took over from settings.json's own `questions`, which stays as a legacy value that can only tighten: a stored `defer` still keeps the question for the owner whatever the guardrails allow (contract [`when-away.ts`](../../_shared/sandbox-contract/src/schemas/when-away.ts) `nightQuestionsBy`). Whether agents carry on, after how long, and the board's moon stay settings.json's `whenAway`. So the guardrails are the one place that answers "do agents stop for you", whether or not you are there; Agent ▸ Finishing, the Agent page's summary, the Agents board's moon and a conversation's menu show their answer and link here.
- `capabilities.proposals` allowed answers an agent's `environment`, `automation` and `instruction` needs as a person's Approve would, recorded as the guardrails' yes ([needs.md](needs.md), the person's side). A tool approved this way is rebuilt in once no agent is mid-turn where `sandbox.restart` is allowed too, else at the owner's Rebuild press. A proposal from a tainted turn still gets its card, and so does one that any tainted turn asked for before (the need is stamped `outside` as it is asked, [`unasked.ts`](../../_sandbox/sandbox/src/needs/unasked.ts)): each of the three outlives its turn (a build step run as root, unattended work, words every later conversation is told), so one planted by outside content would persist past it.
- `sandbox.restart` decides whether the sandbox may restart itself with nobody pressing. Allowed (Comfort), a ready release installs itself once no agent is mid-turn, and so does a rebuild of an environment the guardrails approved, on the owner's machine through its `ic` and on a hosted sandbox through the platform's self-change door ([`hosted-self-change.ts`](../../_platform/api/src/sandbox/hosted/self-change/hosted-self-change.ts)); turns the restart cut are continued. Asked (Secure), both wait for the owner's press, and the update card says the guardrails hold it (the auto-updater's `guardrails` hold, [`auto-update.ts`](../../_sandbox/sandbox/src/system/updates/auto-update.ts)). A breaking release always waits for the owner's consent, whatever the guardrails say.
- `capabilities.extensions` allowed approves a pending workspace extension's declared powers and a Claude Code hook set into the same ledgers as the owner's press, with `by: "guardrails"`, listed under Sandbox-wide permissions to take back. A hook set the owner dismissed, or took back, is never approved this way. Three extensions wait for the press under Comfort too, their processes stopped ([`unasked-extensions.ts`](../../_sandbox/sandbox/src/extensions/unasked-extensions.ts)): one that declares a daemon route, since the manifest is the agent's to write; every one found while a running turn has taken in outside content; and one the owner took back. The last two are held in `extension-holds.json` under the history root ([`extension-approvals.ts`](../../_sandbox/sandbox/src/capabilities/extension-inventory/extension-approvals.ts)), so the hold outlives the turn. Asked, pending extensions' processes are stopped and both wait for the press. Checkout hooks are outside it.
