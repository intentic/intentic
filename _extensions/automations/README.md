# automations

The Automations rail view, where the owner creates, edits and watches every automation in the sandbox: the saved ones it fires, and the watches and loops a conversation set on itself, each said by when it acts, what runs and how long it lasts.

It runs in the browser. The sandbox fires automations and records runs ([src/automations](../../_sandbox/sandbox/src/automations)); this view reads and writes the definitions.

## Rules

- It names no integration. Triggers, templates and watch kinds come from the sandbox's catalog, which merges every enabled extension. An automation whose extension is gone must stay editable.
- When, Runs and Lasts are worked out from the stored records ([automation-axes.ts](../../_shared/sandbox-contract/src/schemas/automation-axes.ts)), not stored.
- The sandbox saves only a whole automation, so single-field changes are queued and each is applied to the latest copy.
- Send a model rung only when the user picked one here, or a save undoes a move made on the Jobs page.
- The only number on the page is the rail tile's own ([attention.ts](src/attention.ts)): what the sandbox switched off for failing, on its shelf and over the group that opens the page. No shelf or filter says how many it holds.
- An opened automation leads with its purpose and what each run came to, in the run's own closing words, which the sandbox keeps (`said`). Never ask agents to write for this page. The prompt and the check's raw answer are agents' text: they stay shut under "How it works".
- A conversation's watches and loops are read from the agents list, not from `automations.json`, and end with their conversation.

## Key files

- [src/AutomationsView.vue](src/AutomationsView.vue): the page.
- [src/useAutomations.ts](src/useAutomations.ts): queries and saves.
- [src/useAutomationForm.ts](src/useAutomationForm.ts): the one form for create and edit.
- [src/properties/automationWrites.ts](src/properties/automationWrites.ts): queued single-field saves.
- [src/detail/AutomationDetail.vue](src/detail/AutomationDetail.vue): an automation opened.
- [src/standing/standing.ts](src/standing/standing.ts): conversations' watches and loops.
- [src/calendar/calendarModel.ts](src/calendar/calendarModel.ts): the calendar week.

## Commands

```sh
pnpm --filter @intentic/ext-automations test
```
