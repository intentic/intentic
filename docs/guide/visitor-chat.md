# Add a chat to your website

One script tag gives your visitors a chat bubble. An agent answers them, you do, or you first and the agent when you don't.

1. Open **Sandbox ▸ Extensions**, browse, and install **Visitor chat**.
2. Open **Automations**, choose **New automation**, then the **Visitor chat** template.
3. Say in the instructions what your site is about.
4. Under **Allowed sites**, list each address on its own line, such as `https://example.com`.
5. Pick who answers:

   | Who answers | What happens |
   | --- | --- |
   | The agent, at once | Every message starts the agent, like a chat bot |
   | You first, then the agent | You are notified. The agent answers if nobody has after the time you set, 1 minute at first |
   | Only you | No agent starts unless you hand it a chat |

6. Set **Who can chat**, **Bot check** and **Daily message limit**, then create it.
7. Press **Get the embed code** on the automation and paste the line before `</body>` on your pages:

```html
<script src="https://<your sandbox's address>/door/intentic.visitor-chat/widget.js"
        data-automation="visitor-chat" defer></script>
```

8. Reload your site. **Has it loaded?** lists the sites that asked. A refused one has **Allow** beside it.

Or ask an agent: "Add a chat to https://example.com that only I answer. Its agent may read docs/guide."

## Answer visitors

Every chat is on the **Contacts** page, under **Visitors**, whoever answers it. Open one to read it, write back, take it over or hand it to the agent. Once you write in a chat it is yours until you press **Let the agent answer**.

## Before a public site

The agent can only read and search, but it can quote every file that is not hidden. Under **Sandbox ▸ Roles ▸ Visitor chat ▸ Access ▸ What it may reach**, limit it to folders visitors may hear about, such as your docs.

## Good to know

- `https://example.com` and `https://www.example.com` are two sites. List both.
- The daily limit is 200 messages if you leave it blank. Each one the agent answers runs a turn on your account.
- Only the sandbox's owner and maintainers read visitors' chats. A chat is kept for 90 days after its last message.
- Visitors see which answers came from an AI and which from your team.
- With **Before it runs** set to **Asks you first**, every message waits in **Attention** on the Agents board.
- While the sandbox is off, there is no bubble. An open chat says it is offline and reconnects by itself.
