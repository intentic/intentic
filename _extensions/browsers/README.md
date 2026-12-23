# browsers

Adds the **Your Chrome** and **Your Edge** connection cards, so agents can work in your own signed-in browser.

It holds no code. The sandbox pairs the browser with a one-time code and writes the agent's instructions, and the
[browser extension](../../_devices/webext) enforces which sites are allowed.

## Rules

- Everything an agent must read goes in [skills/chrome/SKILL.md](skills/chrome/SKILL.md). Only that file reaches the
  agent; a file beside it never does.

## Key files

- [intentic-extension.json](intentic-extension.json): the two cards, their install links and steps.
- [skills/chrome/SKILL.md](skills/chrome/SKILL.md): the agent's instructions for a connected browser.
- [webext.handler.ts](../../_sandbox/sandbox/src/capabilities/handlers/webext.handler.ts): pairing and status.
