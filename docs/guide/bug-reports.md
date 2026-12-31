# Collect bug reports from your users

Crashes and written reports from your site arrive grouped in your sandbox, where an agent can reproduce and fix them.

1. Open **Sandbox ▸ Extensions**, browse, and install **Issues**.
2. Open **Automations**, choose **New automation**, then the **Bug reports** template.
3. Under **Allowed sites**, list each address, such as `https://example.com`, and create it.
4. Paste the reporter before `</body>` on your pages:

```html
<script src="https://<your sandbox's address>/door/intentic.issues/sdk.js"
        data-automation="bug-reports" data-release="<commit>" defer></script>
```

With a bundler, install `@intentic/issue-sdk` and call `init()`.

5. Open **Issues**. For each bug press **Investigate**, **Resolve** or **Ignore**.

Crashes with the same error trace are one issue with a count. A new one wakes the agent, and so does a fixed one that comes back.

## What gets sent

- Uncaught errors, with the stack and the page.
- What people write. To offer a form, call `Intentic.openReportDialog()` from your own link.
- Recent console warnings, failed requests (never their contents), page changes and clicks. Keystrokes are never recorded.

A `beforeSend` hook can change or drop any report.

## Good to know

- The agent waits for your yes in **Attention** on the Agents board until you set **Before it runs** to **Runs on its own**.
- Set `data-release` so the agent reads the code that crashed. You do not need source maps.
- `www` and the bare domain are two sites. List both.
- If every crash reads "Script error.", add `crossorigin` to the script tag that threw.
- While the sandbox is off, nothing is collected and your page is unaffected.
