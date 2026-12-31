# Add a chat to your website

One script tag gives your visitors a chat bubble that your agent answers, and you can watch or take over.

1. Open **Sandbox ▸ Extensions**, browse, and install **Visitor chat**.
2. Open **Automations**, choose **New automation**, then the **Visitor chat** template.
3. Say in the instructions what your site is about.
4. Under **Allowed sites**, list each address on its own line, such as `https://example.com`.
5. Set **Who can chat**, **Bot check** and **Daily message limit**, then create it.
6. Press **Embed code** on the automation and paste the line before `</body>` on your pages:

```html
<script src="https://<your sandbox's address>/door/intentic.visitor-chat/widget.js"
        data-automation="visitor-chat" defer></script>
```

7. Reload your site. **Has it loaded?** lists the sites that asked. A refused one has **Allow** beside it.

Each visitor's thread is a conversation on your Agents board. Use **Write as agent** to answer yourself.

## Good to know

- `https://example.com` and `https://www.example.com` are two sites. List both.
- The agent can only read and search your workspace. No commands, web, connections or secrets.
- The daily limit is 200 messages if you leave it blank. Each one runs an agent turn on your account.
- With **Before it runs** set to **Asks you first**, every message waits in **Attention** on the Agents board.
- A reply that could not be shown at once waits up to 30 days for the visitor's next page load.
- While the sandbox is off, the bubble does not load.
