# Give agents a role

A role says which accounts an agent speaks through, where it starts and what it is told.

1. Open **Sandbox ▸ Roles** and press **Add a role**.
2. Fill in its tabs:

   | Tab | What you set |
   | --- | --- |
   | Speaks as | Name, what it is for, and the accounts it signs in as |
   | Access | The folder it starts in, and what it may reach |
   | Runs on | Which list on the model ladder its conversations use, and its repositories |
   | What it is told | System prompt and skills |

3. To fence it in, open a row under **Access ▸ What it may reach**, change it and press **Save**. AI accounts and extensions are in **Advanced**.
4. In a conversation, pick the role with **Acts as**, or type `@role:`.

Turn on **Match new chats to a role** to match a new conversation by its first message.

## Built-in roles

| Role | Speaks through | Used by |
| --- | --- | --- |
| All accounts | Every signed-in account you may use | Chats where you pick no role |
| No accounts | None of your signed-in accounts | Unattended runs that name no role |

## Good to know

- A role never reaches more than the person it works for.
- A tool the role may not use is not there at all.
- A subagent, an agent that another agent starts, always takes that agent's role.
- A role with no list on the model ladder leaves the model to the conversation. An automation uses its own list, whatever its role says.
- A folder limit prevents mistakes, not a shell. Turn **Commands** off if the agent must stay inside.
- An agent that needs more can ask you. A shelf is a group of tools:

```bash
grants request shelf web --why "needs the docs"
```
