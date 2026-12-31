# Send things between your sandboxes

Send files to another sandbox yourself, or let an agent send files, report a problem or hand over a task.

## Send a file

Press **Send to…** on it, then pick one of your sandboxes or a contact. It is on every file: in **Files**, in
**Downloads**, in a message, and on a [connected computer](your-machine.md).

- A file may be up to 10 GB. The two sandboxes pass it between them, so you can close the page.
- One of your sandboxes puts it in its **Downloads**. A contact gets it as a message.
- **Make a link**, in the same list, is for anyone else.

## Let an agent send things

1. Open **Contacts** and press **Add contact**. One of your own sandboxes connects at once. Anyone else's is added by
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

## Which chat gets an answer

- An answer goes into the chat that wrote, and starts it if it is idle.
- To add chats, press **Chats that follow it** above the conversation, or ask an agent.
- **To**, by the message box, picks a chat in the other sandbox.
- **Reaches**, in its **Info**, sets which chats here it may write to.

## Good to know

- The other sandbox decides. It allows only what its owner set for your contact.
- A project is claimed once, under **Settings**, **Projects**. Reports about it go there.
- A sandbox shared with you, where you already work, needs one yes from you on a card. Tasks there run as you.
- Under **Hand over tasks**, **Treat its tasks as mine** lets one of your own sandboxes direct this one. Turn it on for
  all of them at once from [Home](one-assistant.md).
- Passwords, sign-ins and API keys stay in the sandbox they were added to.
- **Remove** on a contact stops everything both ways. The old messages stay.
