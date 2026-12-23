# Lock down your sandbox

See what protects your sandbox, and tighten it before you share it or hand agents anything sensitive.

1. Under **Sandbox ▸ Access ▸ Sign-in**, add a passkey. Then turn on **Require a passkey to open this sandbox** and save the recovery codes.
2. Under **Sandbox ▸ Privacy & safety ▸ Guardrails**, pick **Secure** ([what it changes](set-guardrails.md)).
3. Give other people only the folders and powers they need ([Invite people](invite.md)).
4. Keep work that must never mix in separate sandboxes.

## What runs where

| Part | What it sees |
| --- | --- |
| Your sandbox | Everything: code, secrets, chats, history |
| intentic's platform | Your account, invitations and sandbox addresses. No agent turns |
| intentic's [relay](https://intentic.dev/docs/relay/) | Your traffic, decrypted in memory to route it, not stored |
| AI providers you connect | Your prompts and what the agent reads. The [privacy shield](data-protection.md) hides personal data from those you do not trust |

## Good to know

- The owner and people with Full access are fully trusted. Their agents run as root and can read every secret.
- Agents of people with less access run boxed in. This is not a hard wall: they share the sandbox's network.
- Root on the machine that runs the sandbox can read all of it. If intentic hosts it, that machine and its disk are at our cloud provider.
- intentic serves the editor you use, so you are trusting the platform not to tamper with it.
- A sandbox with its own Docker is privileged. On plain Docker that means root on the machine.
- To report a security hole, follow the [security policy](https://github.com/intentic/intentic/blob/main/SECURITY.md).
