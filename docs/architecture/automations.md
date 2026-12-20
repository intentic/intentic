# Automations

An automation is anything the sandbox starts by itself, without a person sending a message. They are all described in the same way, by three properties: **when** it acts, **what runs** when it does, and **how long** it stays armed. The editor's Automations view lists every kind in those terms, whether the owner saved it or a conversation set it up for itself.

```mermaid
flowchart LR
    when["When<br/>schedule · event · arrival · condition · until done"] --> runs["What runs<br/>a new agent · this conversation · a chain of steps · a notification"]
    runs --> lasts["How long<br/>once · until it fires · forever"]
```

## The three properties

- **When.** A *schedule* (cron, or one moment). An *event* in the sandbox (work lands, a webhook, a turn settles). An *arrival* from a listener (a Slack message, an e-mail, a visitor's chat). A *condition* the sandbox checks on a clock until it holds (a command's exit code, a page that changed, a package version that shipped). *Until done*: a loop's rounds, each started when the one before it ends, until its check passes.
- **What runs.** *A new agent*: a fresh conversation with the automation's prompt. *This conversation*: an existing conversation, woken with what the check saw. *A chain of steps*: a designed workflow, each step a loop in a conversation of its own. *A notification*: no model runs, and your devices are told.
- **How long.** *Once*: a one-time wake, or a loop that ends when it is done. *Until it fires*: a watch that disarms itself the first time its condition holds. *Forever*: until someone switches it off. A saved automation can also end on a date, and a condition watch always has a deadline, when it wakes its conversation anyway.

`automationAxes` ([`automation-axes.ts`](../../_shared/sandbox-contract/src/schemas/automation-axes.ts) in the contract, beside the `automations.ts` schema it reads) works out the three from a saved automation, and `conditionWatchAxes` and `LOOP_AXES` do the same for a conversation's watch and loop. Nothing stores them: they are a reading of each kind's own record, so no stored format changed when the grammar arrived. Extensions read the module as `@intentic/sandbox-contract/schemas/automation-axes`, on the extension API's wire (`EXTENSION_WIRE`) since 2.84.0. Turning the axes into words stays with whoever shows them: the Automations extension's [`axesWords.ts`](../../_extensions/automations/src/axes/axesWords.ts). (2026-12-20: moved from the extension, where it sat for a day only because the extension API version needed to put it on the wire could not be recorded yet.)

## The kinds, read in that grammar

| Kind | When | What runs | How long | Stored | Started by |
| --- | --- | --- | --- | --- | --- |
| Saved automation | schedule, event or arrival | a new agent, a conversation, a notification, or an extension's handler | once, until it fires, forever, or until a date | `.intentic/config/automations.json` ([automations/](../../_sandbox/sandbox/src/automations)) | the owner in the Automations view, or an agent with `automations propose` that the owner approves |
| Saved watch | condition (an automation with a check) | the same as a saved automation | usually until it fires | `.intentic/config/automations.json` | the owner, or an agent with `automations propose` that the owner approves |
| Condition watch | condition | this conversation | until it fires, with a deadline | the conversation's watch journal ([watchers.ts](../../_sandbox/sandbox/src/agent/verification/watchers.ts)) | an agent, with `mcp__watch__start` |
| Loop | until done | this conversation | once, when its check passes or its rounds run out | `.intentic/records/loops.json` ([loops/](../../_sandbox/sandbox/src/loops)) | an agent with `agents loop`, or the composer |
| Chain of steps | by hand, or an event: a pipeline calling its gate | a chain of steps | once per run | `.intentic/config/workflows.json` ([workflows/](../../_sandbox/sandbox/src/workflows)) | the owner in the Workflows view, or a pipeline through the gate |
| Context continue | a turn stopped on a large context | this conversation, in a fresh session | as many times in a row as the `contextContinues` setting allows | nothing of its own | the sandbox, or `agents continue` |

A conversation's condition watches and loops live with the conversation and end with it, so they are read from the agents list (each card's `watches` and `loop`) rather than copied into `automations.json`. The view puts them on a shelf of their own, **Conversations**, where each can be opened or stopped. A gated workflow's run shows in the Workflows view, and a held wake (an automation that needs approval before it runs) is answered on the Asks page.

## Workflow, chain of steps, fan-out

"Workflow" means one thing: a designed chain of steps, saved in `workflows.json` and run step by step. The editor calls it a chain of steps wherever it is one of the choices for what runs.

An agent's orchestration script, which coordinates subagents so that many of them cost one call, is a **fan-out**. Its tools are `mcp__subagents__fanout`, `fanout_status` and `fanout_stop`. Until 2026-12-19 they were named `workflow`, `workflow_status` and `workflow_stop`. The old names still work: the Claude Code harness maps them to the new ones (`FANOUT_TOOL_ALIASES` in [`fanout-tool-names.ts`](../../_sandbox/sandbox/src/agent/subagents/workflows/fanout-tool-names.ts)), and the runner door maps an older runner's forwarded call the same way. A fan-out's code and its record keep their old internal names (`agent/subagents/workflows/`, `ScriptRun`), which are not seen by the agent or the owner.

## Where to change things

- What an automation can do: [automations/](../../_sandbox/sandbox/src/automations) in the daemon, and the contract's `automations.ts` schema.
- How a kind reads on the three axes: the contract's [`automation-axes.ts`](../../_shared/sandbox-contract/src/schemas/automation-axes.ts). A new value on an axis, or a new export, is a change to the extension wire: record a new extension API minor (`_shared/extension-api/src/version.ts` and `surface.json`).
- How it reads on screen: the Automations extension ([_extensions/automations](../../_extensions/automations)), whose rows, drawer and draft all say When, Runs and Lasts.
- What an agent is told about them: the seed skill's [automations-and-extensions.md](../../_sandbox/sandbox/seed-skills/intentic/references/automations-and-extensions.md).
