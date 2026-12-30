# Run agents on another computer

Use another computer's processor, memory and tools while the conversation stays in your sandbox.

1. [Connect the computer](your-machine.md) and turn on **Manage sandboxes on this device**.
2. Open **Devices**, find the computer and press **Add runner** under **Runners**.
3. Name it with lowercase letters, digits and dashes. Wait until it shows **Ready**.
4. Start a new agent and pick the runner under **Where this runs**.

To send only heavy commands away (tests, type checks, builds), switch **Sandbox ▸ Agent** to **Advanced** and choose a computer under **Tools ▸ Where heavy work runs**.

From inside an agent:

```bash
agents spawn --provider <id> --model <id> --on <runner> '<task>'
remote-run -- pnpm test
```

A runner has only what git carries, fetched submodules too. An agent copies other files from your sandbox:

```bash
bring refs/niri
```

## Good to know

- The first message fixes where a conversation runs. **Move here** brings it back with its work. Agents can too; the chat says who and why.
- Every model you connected runs on a runner, on your sandbox's sign-in. A runner on an older version has to be updated first; your sandbox does that by itself while nothing runs there, or brings the conversation back.
- Grok on OpenCode, Kimi CLI, Pi and agents you installed yourself are the exceptions: their own program keeps the sign-in. A new conversation on one of them runs in your sandbox instead and says so.
- Your sandbox keeps the transcript, the cards and the agent's copy of the files. You review and land there.
- A runner gets none of your stored secrets or connections, only what its model needs. `bring` copies one way, and never key files such as `.env`.
- A runner connects out to your sandbox, so it works behind a home router.
- A runner installs the tools your sandbox expects after it connects. Until it has them, no work is sent there automatically.
- If a runner is offline, a conversation placed on it says so and stays there. If it [drops out during a turn](chat-resources.md), the agent works on there. Anything that would start its next turn waits until the two reconnect.
- A runner's copy of your repositories follows your sandbox, old versions of big files last. Automations, approvals and backups run only in your sandbox.
- A runner follows your sandbox's settings, privacy shield and guardrails. On an older version it keeps its own shield and guardrails until updated.
