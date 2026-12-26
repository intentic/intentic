# Send things between your sandboxes

Let an agent in one sandbox send files, report a problem or hand a task to another sandbox.

1. Open **Messages** and press **Add contact**. One of your own sandboxes connects at once. Anyone else's is added by
   its address, and its owner accepts the request.
2. In the other sandbox, open the new contact's **Info** and set **What it may do here**.
3. Ask your agent to send what you need. It uses the `contacts` command:

```sh
contacts send <contact> report.pdf --text "Here it is"
contacts task <contact> "Fix the failing build"
contacts report github.com/you/project --title "Crash on start"
```

| Command | What arrives there |
| --- | --- |
| `contacts send` | A message with up to 20 files, 10 MB in all |
| `contacts task` | A conversation of its own. The answer comes back to you |
| `contacts report` | A problem, in the sandbox that claims the project |

## Good to know

- The other sandbox decides. It allows only what its owner set for your contact.
- A project is claimed once, under **Settings**, **Projects**. Reports about it go there.
- A sandbox shared with you, where you already work, needs one yes from you on a card. Tasks there run as you.
- Under **Hand over tasks**, **Treat its tasks as mine** lets one of your own sandboxes direct this one. Turn it on for
  all of them at once from [Home](one-assistant.md).
- Passwords, sign-ins and API keys stay in the sandbox they were added to.
- **Remove** on a contact stops everything both ways. The old messages stay.
