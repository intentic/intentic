# chatgpt

Lets an agent send ChatGPT a prompt and read the answer, in a sandbox account's browser or in your own.

The tools are `chatgpt_send` and `chatgpt_read`. The engine in [src/kit](src/kit) is shared: the
[browser extension](../../_devices/webext) and the desktop app's [local-files](../../_devices/local-files) run it too.

## Rules

- ChatGPT's page will change. Every lookup it relies on is in [site.ts](src/kit/chatgpt/site.ts), marked as seen or
  guessed. Start there.
- The kit never presses ChatGPT's own confirmation buttons. The answer says ChatGPT is waiting on the person.
- Each sandbox chats in its own ChatGPT project with project-only memory, so your saved memories stay out.
- An extension tool is not told how long the runtime waits for it. A cut-off wait still sent the prompt, so collect
  with `chatgpt_read` and never send twice.
- Any other picture is the sandbox's `make_image`. Use `mode: "image"` only for one made in ChatGPT.

## Key files

- [src/served-tools.ts](src/served-tools.ts): the tools and where each call goes.
- [src/where.ts](src/where.ts): which browser a call runs in, and the refusals.
- [src/sandbox/account-host.ts](src/sandbox/account-host.ts): the engine in a sandbox account's browser.
- [src/owner.ts](src/owner.ts): a call in your own browser.
- [src/kit/chatgpt/engine.ts](src/kit/chatgpt/engine.ts): the chat itself.
