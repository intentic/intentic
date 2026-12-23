# Automations

An automation is anything the sandbox starts by itself, without a person sending a message. They are all described in the same way, by three properties: **when** it acts, **what runs** when it does, and **how long** it stays armed. The editor's Automations view lists every kind in those terms, whether the owner saved it or a conversation set it up for itself.

```mermaid
flowchart LR
    when["When<br/>schedule · event · arrival · condition · until done"] --> runs["What runs<br/>a new agent · this conversation · a chain of steps · a notification"]
    runs --> lasts["How long<br/>once · until it fires · forever"]
```

## The three properties

- **When.** A *schedule* (cron, or one moment). An *event* in the sandbox (work lands, a webhook, a turn settles). An *arrival* from a listener (a Slack message, an e-mail, a visitor's chat). A *condition* the sandbox checks on a clock until it holds (a command's exit code, a page that changed, a package version that shipped). *Until done*: a loop's rounds, each started when the one before it ends, until its check passes.
- **What runs.** *A new agent*: a fresh conversation with the automation's prompt. *This conversation*: an existing conversation, woken with what the check saw. *A person's assistant*: the conversation that person keeps with the sandbox, opened for them if they never have; what it answers is sent to their devices. *A chain of steps*: a designed workflow, each step a loop in a conversation of its own. *A notification*: no model runs, and your devices are told.
- **How long.** *Once*: a one-time wake, or a loop that ends when it is done. *Until it fires*: a watch that disarms itself the first time its condition holds. *Forever*: until someone switches it off. A saved automation can also end on a date, and a condition watch always has a deadline, when it wakes its conversation anyway.

`automationAxes` ([`automation-axes.ts`](../../_shared/sandbox-contract/src/schemas/automation-axes.ts) in the contract, beside the `automations.ts` schema it reads) works out the three from a saved automation, and `conditionWatchAxes` and `LOOP_AXES` do the same for a conversation's watch and loop. Nothing stores them: they are a reading of each kind's own record, so no stored format changed when the grammar arrived. Extensions read the module as `@intentic/sandbox-contract/schemas/automation-axes`, one of the contract's subpaths an extension may import (`EXTENSION_WIRE`). Turning the axes into words stays with whoever shows them: the Automations extension's [`axesWords.ts`](../../_extensions/automations/src/axes/axesWords.ts). (2026-12-20: moved from the extension, where it sat for a day only because the extension API version needed to put it on the wire could not be recorded yet.)

## The kinds, read in that grammar

| Kind | When | What runs | How long | Stored | Started by |
| --- | --- | --- | --- | --- | --- |
| Saved automation | schedule, event or arrival | a new agent, a conversation, a person's assistant, a notification, or an extension's handler | once, until it fires, forever, or until a date | `.intentic/config/automations.json` ([automations/](../../_sandbox/sandbox/src/automations)) | the owner in the Automations view, or an agent with `automations propose` that the owner approves |
| Saved watch | condition (an automation with a check) | the same as a saved automation | usually until it fires | `.intentic/config/automations.json` | the owner, or an agent with `automations propose` that the owner approves |
| Condition watch | condition | this conversation | until it fires, with a deadline | the conversation's watch journal ([watchers.ts](../../_sandbox/sandbox/src/agent/verification/watchers.ts)) | an agent, with `mcp__watch__start` |
| Loop | until done | this conversation | once, when its check passes or its rounds run out | `.intentic/records/loops.json` ([loops/](../../_sandbox/sandbox/src/loops)) | an agent with `agents loop`, or the composer |
| Chain of steps | by hand, or an event: a pipeline calling its gate | a chain of steps | once per run | `.intentic/config/workflows.json` ([workflows/](../../_sandbox/sandbox/src/workflows)) | the owner in the Workflows view, or a pipeline through the gate |
| Context continue | a turn stopped on a large context | this conversation, in a fresh session | as many times in a row as the `contextContinues` setting allows | nothing of its own | the sandbox, or `agents continue` |

An arrival somebody is waiting on (a Slack message, a visitor's chat, a message from another sandbox) can only start a new agent, since nothing else would answer them. Sources nobody waits on say so (`unanswered` in the catalogue: pipelines, and [phones](phone-rules.md)), and their events may go to any of these.

A conversation's condition watches and loops live with the conversation and end with it, so they are read from the agents list (each card's `watches` and `loop`) rather than copied into `automations.json`. The view puts them on a shelf of their own, **Conversations**, where each can be opened or stopped. A gated workflow's run shows in the Workflows view, and a held wake (an automation that needs approval before it runs) is answered on the Asks page.

## Which models a new agent runs on

A saved automation whose *what runs* is a new agent is a job, listed on Agent ▸ Jobs next to the sandbox's own and the extensions' (`GET /settings/model-roles`, [`declared-roles.ts`](../../_sandbox/sandbox/src/agent/models/declared-roles.ts) `servedModelRoles`). Its id is `automation-<id>`, and when the automation's id is not a job id it is shortened and given a digest ([`automationJob`](../../_shared/sandbox-contract/src/schemas/automations.ts)). It runs on the rung of the model ladder its job is placed on (`roleSetups`), with the fallbacks, accounts and allowances every job gets. A fire whose model's allowance is spent moves the wake to the rung's next model ([`wake-fallback.ts`](../../_sandbox/sandbox/src/automations/wake/wake-fallback.ts)).

The automation record does not store the rung. A save may name one (`setup`), and the daemon writes that to `roleSetups` ([`automation-rung.ts`](../../_sandbox/sandbox/src/automations/automation-rung.ts)). A new automation that names none goes on Medium. The list reports each automation's current rung, read back from `roleSetups`, and removing an automation removes its placement. A save that still sends its own `models` list is put on the rung holding exactly those models, and a rung named after the automation is made when none holds them. At start the daemon moves every stored list the same way (`moveOwnListsOntoRungs` in [`automation-save.ts`](../../_sandbox/sandbox/src/automations/automation-save.ts)). An automation keeps running on its own list only while the ladder is full (20 rungs). An edit that leaves that list as it was keeps it, and naming a rung moves the automation onto that rung.

The role an automation wears never decides its model: the fire walks its own job's rung and names the model on the turn, and a turn that names one is not asked about its role. _2026-12-23: a role's card held its own list of models until then, so a role worn only by an automation showed models nothing ran on. The role is a job of its own now (`role-<id>`, for its chats), and its page lists each automation wearing it with the rung that one runs on._

Until 2026-12-20 each automation named its own ordered models, and the Automations extension had its own editor for them. That meant two places to say what a run falls back to, and most automations had a single model with no fallback.

## Workflow, chain of steps, fan-out

"Workflow" means one thing: a designed chain of steps, saved in `workflows.json` and run step by step. The editor calls it a chain of steps wherever it is one of the choices for what runs.

An agent's orchestration script, which coordinates subagents so that many of them cost one call, is a **fan-out**. Its tools are `mcp__subagents__fanout`, `fanout_status` and `fanout_stop`. Until 2026-12-19 they were named `workflow`, `workflow_status` and `workflow_stop`. The old names still work: the Claude Code harness maps them to the new ones (`FANOUT_TOOL_ALIASES` in [`fanout-tool-names.ts`](../../_sandbox/sandbox/src/agent/subagents/workflows/fanout-tool-names.ts)), and the runner door maps an older runner's forwarded call the same way. A fan-out's code and its record keep their old internal names (`agent/subagents/workflows/`, `ScriptRun`), which are not seen by the agent or the owner.

## Where to change things

- What an automation can do: [automations/](../../_sandbox/sandbox/src/automations) in the daemon, and the contract's `automations.ts` schema.
- How a kind reads on the three axes: the contract's [`automation-axes.ts`](../../_shared/sandbox-contract/src/schemas/automation-axes.ts). Extensions read it, so it changes as the rest of the contract does, by addition. A new value or export needs no extension API version: that moves only when the API's own members change.
- How it reads on screen: the Automations extension ([_extensions/automations](../../_extensions/automations)), whose rows, drawer and draft all say When, Runs and Lasts.
- What an agent is told about them: the seed skill's [automations-and-extensions.md](../../_sandbox/sandbox/seed-skills/intentic/references/automations-and-extensions.md).
