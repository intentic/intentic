# Set up an agent that does one job by itself

Give one job its own sandbox, with its tools, accounts and rules, and let events of that job wake it.

1. Create a sandbox named for the job, such as `customer-support` ([Quickstart](quickstart.md)).
2. Tell the agent which tools the job needs, and approve that change under **Sandbox ▸ Environment**. That card is the sandbox's installed tools.
3. Add the services it works with on **Connections** ([Connections](capabilities.md)). Credentials stay in this sandbox.
4. Write the job's rules in `AGENTS.md` and its procedures as skills in `.claude/skills`. This changes the results more than anything else.
5. Give it real tasks in a conversation and [review what it changes](review.md).
6. Add [automations](schedule-work.md) for the events of the job: a nightly cleanup, new mail, a failed build.
7. Decide what it may do alone ([Set guardrails](set-guardrails.md)).

## A new sandbox or a new role?

| What differs | Use |
| --- | --- |
| The work: tools, systems, code | A new sandbox |
| Only the accounts it speaks as | A [role](roles.md) in the same sandbox |
| Only the amount of work | More agents [at once](parallel-agents.md) |

## Several of them

One sandbox per job makes a team. [Create them from a file](fleet.md) and [pair them](between-sandboxes.md) so one can hand another work.

## Good to know

- One sandbox reaches another only through a connection or contact you approved.
- If it posts or mails more than it should, give it a role with fewer accounts, or make that step wait under [Guardrails](set-guardrails.md).
- If work stops overnight, look in **Attention** on the Agents board for a step waiting for your yes. If there is none, the machine may be asleep.
