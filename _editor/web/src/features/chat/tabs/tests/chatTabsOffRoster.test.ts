import { AgentsListSchema } from "@intentic/sandbox-contract/schemas/agents-list";
import { useChat } from "../../../../models/conversations/run/useChat";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";
import { chatList } from "../../../../testing/mountedChatList";

const archived = jest.fn(async () => AgentsListSchema.parse({ agents: [], rev: 0 }));
jest.doMock("../../../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: fakeSandboxRpc({ agents: { archived } }) }));

const mountList = chatList();

it(`names a chat the roster does not hold by its own title, and asks the daemon whether it was archived`, async () => {
    const chat = useChat().active.value;
    // Registered, so it is an agent merely off the roster, not a draft.
    chat.registered.value = true;
    chat.title.value = `Pipeline triggers · implement`;
    const { row } = await mountList();
    expect(row(chat.conversationId)?.textContent).toContain(`Pipeline triggers · implement`);
    expect(archived.mock.calls.length).toBeGreaterThan(0);
});
