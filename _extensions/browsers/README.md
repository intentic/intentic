# browsers

A data-only extension that adds the "Your Chrome" and "Your Edge" connection cards, which let the agent work in the owner's own signed-in browser.

```mermaid
flowchart LR
    card(["browsers<br/>webext cards"]) --> daemon["Daemon webext handler<br/>one-time code · grants"]
    ext["Intentic browser extension<br/>owner's Chrome or Edge"] -->|"outbound WebSocket"| daemon
    daemon --> skill["chrome SKILL.md<br/>per connected browser"]
    skill --> agent["Agent turn"]
```

- For sites the sandbox's own browser cannot reach: passkeys, work SSO, a bank, a datacentre-blocked site. Nothing is copied out of the browser; the agent acts in it while the owner can watch.
- Holds no code. The manifest declares two `webext`-kind cards with their store links and setup steps; the daemon's generic peer handler pairs the browser with a one-time code and writes the skill.
- The far end is the browser extension in [_devices/webext](../../_devices/webext), which connects out to the sandbox and enforces per-site grants through the browser's own permission prompts.
- Both cards share [skills/chrome/SKILL.md](skills/chrome/SKILL.md), templated per connected browser; it tells the agent when to use this browser instead of the sandbox's.
  It also carries how to use the owner's own ChatGPT through the [chatgpt](../chatgpt) extension's tools with
  `browser` (`chatgpt_send` and `chatgpt_read`: its project, files, Deep Research and agent mode) and how to make
  images: the daemon's `make_image` on the `images` server first, a service the owner pays for only when they want it
  (`chatgpt_send` with `mode: "image"` in their own ChatGPT, the by-hand path elsewhere, prompt craft, getting files in
  with `save_media`). The daemon renders only `SKILL.md` into the agent's skills, so everything an agent must read
  lives in that one file; a sibling file would never reach it.
- 2026-12-14: the skill stopped steering pictures to `chatgpt_image` (a background job per image in the owner's
  browser), which the chatgpt extension removed: it averaged 345 s with three calls in four failing, where
  `make_image` draws in the sandbox in about 27 s.

## Key files

- [intentic-extension.json](intentic-extension.json) — the two cards, their install links and guides.
- [skills/chrome/SKILL.md](skills/chrome/SKILL.md) — the agent's instructions for a connected browser.
- [../../_sandbox/sandbox/src/capabilities/handlers/webext.handler.ts](../../_sandbox/sandbox/src/capabilities/handlers/webext.handler.ts) — pairing, grants and connection status for a `webext` card.
