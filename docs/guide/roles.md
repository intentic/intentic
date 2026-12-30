# Give agents a role

A role says which accounts an agent speaks through, where it starts and what it is told.

1. Open **Sandbox ▸ Roles** and press **Add a role**.
2. Fill in its tabs:

   | Tab | What you set |
   | --- | --- |
   | Speaks as | Name, what it is for, the accounts it signs in as, and the name and voice it answers with |
   | Access | The folder it starts in, and what it may reach |
   | Runs on | Which list on the model ladder its conversations use, and its repositories |
   | What it is told | System prompt and skills |

3. To fence it in, open a row under **Access ▸ What it may reach**, change it and press **Save**. AI accounts and extensions are in **Advanced**.
4. In a conversation, pick the role with **Acts as**, or type `@role:`.

Turn on **Match new chats to a role** to match a new conversation by its first message.

## Call a role by name

A new sandbox starts with one role, **Teni**, yours to rename or remove.

1. On the role's **Speaks as** tab, type a name under **Answers to** and pick a voice.
2. In **Settings ▸ Notifications & voice**, turn on **Listen for names on this device**.
3. Say the name, then what you need.

A name you call starts a conversation on that role, with its models. Said while that role's conversation is open, it
goes on there. Up to four roles can have a name, and two names that sound alike are refused.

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
- A language you picked no voice for uses the sandbox's.
- A folder limit prevents mistakes, not a shell. Turn **Commands** off if the agent must stay inside.
- An agent that needs more can ask you. A shelf is a group of tools:

```bash
grants request shelf web --why "needs the docs"
```
