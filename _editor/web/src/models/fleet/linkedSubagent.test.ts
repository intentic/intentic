import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { linkedConversationHref } from "./linkedSubagent";

// A task handed to a linked sandbox opens where it runs: the far conversation, on the far sandbox, through the router's
// own `?sandbox=` arrival. While it waits for that sandbox's owner, it opens where the owner lets it start. A row that is
// not one, or whose sandbox this editor cannot name, has no such address.

const linked = { link: `ops`, sandbox: `ops`, sandboxId: `sbx 1`, conversationId: `link-brave-otter-1` };

const conversation = `/?sandbox=sbx+1&conversation=link-brave-otter-1`;
const messages = insidePath(`sbx 1`, page.messages());

it.each([
    [`a running task`, { kind: `linked`, status: `running`, linked }, conversation],
    // 2026-10-15: a task waited on the far sandbox's owner, and nothing on its row here said where.
    [`a task waiting for that sandbox's owner`, { kind: `linked`, status: `pending`, linked }, messages],
    // 2026-11-24: one handed over as the person is theirs over there; nothing waits on an owner's Allow.
    [`a pending task handed over as the person`, { kind: `linked`, status: `pending`, linked: { ...linked, via: `person` } }, conversation],
    [`a spawned child`, { kind: `spawned`, status: `pending`, linked: undefined }, undefined],
    [`a link that never learned its sandbox's id`, { kind: `linked`, status: `pending`, linked: { ...linked, sandboxId: undefined } }, undefined],
] as const)(`knows where %s opens`, (_case, session, href) => {
    expect(linkedConversationHref(session)).toBe(href);
});
