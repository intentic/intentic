# Run several agents at once

Give each task its own agent and its own copy of the code, so none overwrites another.

1. Press **New agent** and write the task.
2. Press **New agent** again for the next one. Each works on its own copy of the files, a branch named `agent/<conversation>`. To compare up to four models on one task, add them with **+** in a new chat's [model list](models.md): each starts its own.
3. Open **Agents** to see them all. The board has three lanes:

   | Lane | What is in it |
   | --- | --- |
   | Attention | Agents waiting for you: a question, a plan, a permission, a failed land. On a wide board, your unsent drafts below them |
   | Active | Agents at work, and those that start by themselves later. On a narrow board, your unsent drafts at the bottom |
   | Finished | Work that is done, landed or ready to land |

4. [Review each one](review.md) and land what you want.

## Subagents

An agent can split its own task. Some engines have a built-in tool for this, which works inside that same turn. intentic can also start a subagent, an agent that another agent starts, with its own conversation and copy, on any connected provider:

```bash
agents providers
agents spawn --provider <id> --model <id> --description "Port the parser" '<task>'
agents wait
```

A subagent's finished work comes back into the copy of the agent that started it, and lands with that work. If it clashes with that agent's edits, that agent is told and brings it across with `agents merge <id>`, or says in its reply what it left out. You are not asked.

## Good to know

- If two agents change the same lines, the second [cannot be applied](review.md) until the conflict is resolved.
- Before each turn the agent's copy is brought up to date with your files. If that would conflict, the copy stays as it was.
- A git submodule you have fetched is in each copy too. Commits in it land, and so does adding or removing one. Uncommitted edits in it do not.
- A subagent sees none of the conversation that started it. Put everything it needs in the task.
- One conversation can run 20 subagents at once, 200 in all, 3 levels deep.
- A subagent's permission and plan cards wait for you. The agent that started it cannot answer them.
- **Stop everything** in a card's menu stops that agent and the subagents it started.
