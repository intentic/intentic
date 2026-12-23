# Run several agents at once

Give each task its own agent and its own copy of the code, so none overwrites another.

1. Press **New agent** and write the task.
2. Press **New agent** again for the next one. Each works on a branch named `agent/<conversation>`.
3. Open **Agents** to see them all. The board has three lanes:

   | Lane | What is in it |
   | --- | --- |
   | Attention | Agents waiting for you: a question, a plan, a permission, a failed land |
   | Active | Agents at work, and conversations you have open |
   | Finished | Work that is done, landed or ready to land |

4. [Review each one](review.md) and land what you want.

## Subagents

An agent can split its own task. Some engines have a built-in tool for this, which works inside the parent's turn. intentic can also start a child agent with its own chat and branch, on any connected provider:

```bash
agents providers
agents spawn --provider <id> --model <id> --description "Port the parser" '<task>'
agents wait
```

A child's finished work comes back into its parent's copy and lands with it. If it clashes with the parent's edits, it stays on the child's branch until `agents merge <id>`.

## Good to know

- If two agents change the same lines, the second one [cannot land](review.md) until the clash is resolved.
- Before each turn the agent's branch is rebased onto your main line. If that would conflict, the branch stays as it was.
- A child sees none of its parent's chat. Put everything it needs in the task.
- One conversation can run 20 subagents at once, 200 in all, 3 levels deep.
- A child's permission and plan cards wait for you. Its parent cannot answer them.
- **Stop everything** in a card's menu stops the agent and every agent below it.
