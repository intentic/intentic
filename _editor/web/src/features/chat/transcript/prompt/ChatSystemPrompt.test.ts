// The one surface that answers "what is this chat actually told". Two promises are pinned here: the list is the
// composition in the order the model reads it, and nothing is fetched until a reader asks — the payload is the whole
// prompt, and a transcript that opened one per pane would pay for it every time.
import "@intentic/testing/dom";
import type { ConversationPrompt } from "@intentic/sandbox-contract/schemas/system-prompt";
import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, createApp, h, ref, toValue } from "vue";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";
import ChatSystemPrompt from "./ChatSystemPrompt.vue";

const PROMPT: ConversationPrompt = {
    prompt: {
        at: Date.now() - 60_000,
        runtime: `claude-code`,
        mode: `intentic`,
        base: { kind: `intentic`, text: `You are an Intentic agent.` },
        sections: [
            { source: `guidance`, title: `Working in this sandbox`, text: `## Working in this sandbox\n\nSearch code with rg.` },
            { source: `role`, title: `Who this turn is acting as`, text: `## Who this turn is acting as\n\nYou are acting as Studio.` },
            {
                source: `memory`,
                title: `Standing instructions for this workspace`,
                text: `## Standing instructions for this workspace\n\nNo legacy support.`,
            },
        ],
    },
};

// The options the component handed the query layer, so the test can read the gate it set rather than the network it
// would have used.
let asked: { enabled?: unknown } | undefined;
const data = ref<ConversationPrompt | undefined>(undefined);

jest.doMock(`../../../../client/sandbox/useSandboxQuery`, () => ({
    useSandboxQuery: (options: { enabled?: unknown }) => {
        asked = options;
        return {
            query: { data, isFetching: ref(false), isSuccess: ref(data.value !== undefined), refetch: jest.fn() },
            error: ref(undefined),
        };
    },
}));
jest.doMock(`../../../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: fakeSandboxRpc() }));

let app: App | undefined;

const mount = (notes?: readonly TurnNote[], fresh = false): HTMLElement => {
    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp({ render: () => h(ChatSystemPrompt, { conversationId: `c-1`, notes, fresh }) });
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(element);
    return element;
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    asked = undefined;
    data.value = undefined;
    document.body.innerHTML = ``;
});

test("nothing is read until the figure is pressed", async () => {
    const element = mount();
    expect(toValue(asked?.enabled)).toBe(false);
    element.querySelector(`button`)?.click();
    await Promise.resolve();
    expect(toValue(asked?.enabled)).toBe(true);
});

test("the base is the first row and the additions follow in the order they were sent", async () => {
    data.value = PROMPT;
    const element = mount();
    element.querySelector(`button`)?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The title alone: each row carries its size beside it, which is the subject of no assertion here.
    const rows = [...document.querySelectorAll(`[role="dialog"] button[aria-expanded] span:first-of-type`)].map((title) => title.textContent?.trim());
    expect(rows).toEqual([`Intentic's own prompt`, ...(PROMPT.prompt?.sections ?? []).map((section) => section.title)]);
});

test("a section's own heading is dropped from the reading and kept in what is copied", async () => {
    data.value = PROMPT;
    mount();
    document.querySelector<HTMLButtonElement>(`button`)?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const role = [...document.querySelectorAll<HTMLButtonElement>(`[role="dialog"] button[aria-expanded]`)].find((row) =>
        row.textContent?.includes(`Who this turn is acting as`),
    );
    role?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const opened = document.querySelector(`[role="dialog"]`)?.textContent ?? ``;
    // The title is drawn once, by the row; the words under it are the section's own.
    expect(opened).toContain(`You are acting as Studio.`);
    expect(opened.match(/Who this turn is acting as/g)).toHaveLength(1);
});

test("the first message's context follows the prompt as its own group, read without waiting on the fetch", async () => {
    mount([{ title: `Map of this project`, text: `## Map of this project\n\nfive areas` }]);
    document.querySelector<HTMLButtonElement>(`button`)?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const dialog = document.querySelector(`[role="dialog"]`);
    expect([...(dialog?.querySelectorAll(`h3`) ?? [])].map((heading) => heading.textContent?.trim())).toEqual([
        `System prompt`,
        `Sent with your first message`,
    ]);
    const row = [...(dialog?.querySelectorAll<HTMLButtonElement>(`button[aria-expanded]`) ?? [])].find((button) =>
        button.textContent?.includes(`Map of this project`),
    );
    row?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const opened = document.querySelector(`[role="dialog"]`)?.textContent ?? ``;
    expect(opened).toContain(`five areas`);
    expect(opened.match(/Map of this project/g)).toHaveLength(1);
});

// On a fresh start's divider the question is what the agent still knows, so its answer leads and stands open.
describe("where a conversation started fresh", () => {
    const MAP: TurnNote = { title: `Map of this project`, text: `## Map of this project\n\nfive areas` };
    const SUMMARY: TurnNote = { title: `Summary of the conversation so far`, text: `## Requests\n\nMake the parser faster.`, carries: `summary` };
    const MESSAGES: TurnNote = { title: `Latest messages`, text: `User: And the lexer?`, carries: `messages` };

    const openOn = async (notes: readonly TurnNote[]) => {
        mount(notes, true);
        document.querySelector<HTMLButtonElement>(`button`)?.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
        const dialog = document.querySelector(`[role="dialog"]`);
        return {
            headings: [...(dialog?.querySelectorAll(`h3`) ?? [])].map((heading) => heading.textContent?.trim()),
            open: [...(dialog?.querySelectorAll(`button[aria-expanded="true"] span:first-of-type`) ?? [])].map((title) => title.textContent?.trim()),
            text: dialog?.textContent ?? ``,
        };
    };

    it("leads with what was carried over, the summary open and whole", async () => {
        const { headings, open, text } = await openOn([MAP, SUMMARY, MESSAGES]);
        expect(headings).toEqual([`Carried over`, `Added by your sandbox`, `System prompt`]);
        expect(open).toEqual([SUMMARY.title]);
        // The summary's first heading is its own section, not a repeat of the row's title.
        expect(text).toContain(`Requests`);
        expect(text).toContain(`Make the parser faster.`);
    });

    it("opens the latest messages where no model wrote a summary", async () => {
        expect((await openOn([MAP, MESSAGES])).open).toEqual([MESSAGES.title]);
    });
});
