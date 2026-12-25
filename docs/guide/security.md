# Lock down your sandbox

See what protects your sandbox, and tighten it before you share it or hand agents anything sensitive.

1. Under **Sandbox ▸ Access ▸ Sign-in**, add a passkey. Then turn on **Require a passkey to open this sandbox** and save the recovery codes.
2. Under **Sandbox ▸ Privacy & safety ▸ Guardrails**, pick **Secure** ([what it changes](set-guardrails.md)).
3. Give other people only the folders and powers they need ([Invite people](invite.md)).
4. Keep work that must never mix in separate sandboxes.

## What runs where

| Part | What it sees |
| --- | --- |
| Your sandbox | Everything: code, secrets, conversations, history |
| intentic's sign-in service | Your account, invitations and sandbox addresses. No agent turns |
| intentic's [relay](https://intentic.dev/docs/relay/) | Your traffic, decrypted in memory to route it, not stored |
| AI providers you connect | Your prompts and what the agent reads. The [privacy shield](data-protection.md) hides personal data from those you do not trust |

## Good to know

- Being signed in is tied to the browser you signed in with. Its key signs every request, so a copied sign-in token opens nothing. Someone who can read that browser's own files can still copy the key.
- The owner and people with Full access are fully trusted. Full access makes someone a maintainer. Their agents run with the sandbox's full control and can read every secret.
- Agents of people with less access run with limits. This is not a hard wall: they share the sandbox's network.
- Whoever controls the machine that runs the sandbox can read all of it. If we run it, that machine and its disk are ours.
- intentic serves the editor you use, so you are trusting intentic not to tamper with it.
- A sandbox allowed to run Docker can control the machine itself.
- To report a security hole, follow the [security policy](https://github.com/intentic/intentic/blob/main/SECURITY.md).
