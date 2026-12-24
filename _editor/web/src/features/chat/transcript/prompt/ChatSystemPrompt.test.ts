// The one surface that answers "what is this chat actually told". Two promises are pinned here: the list is the
// composition in the order the model reads it, and nothing is fetched until a reader asks — the payload is the whole
// prompt, and a transcript that opened one per pane would pay for it every time.
import "@intentic/testing/dom";
import type { ConversationPrompt } from "@intentic/sandbox-contract/schemas/system-prompt";
import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import { waitFor } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import { ref, toValue } from "vue";
import { mounting } from "../../../../testing/mounting";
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

const mounted = mounting();
const mount = (notes?: readonly TurnNote[], fresh = false): HTMLElement =>
    mounted(ChatSystemPrompt, { conversationId: `c-1`, notes, fresh }, { plugins: [(app) => app.use(PrimeVue)] });
// The dialog, once a press raised it: its groups, and its rows by title (each carries its size beside it).
const openOn = async (notes?: readonly TurnNote[], fresh = false) => {
    mount(notes, fresh).querySelector(`button`)!.click();
    await waitFor(() => expect(document.querySelector(`[role="dialog"] h3`)).not.toBeNull());
    const dialog = document.querySelector(`[role="dialog"]`)!;
    const titles = (expanded = ``): (string | undefined)[] => [...dialog.querySelectorAll(`button[aria-expanded${expanded}] span:first-of-type`)].map((title) => title.textContent?.trim());
    return { dialog, titles, headings: [...dialog.querySelectorAll(`h3`)].map((heading) => heading.textContent?.trim()) };
};

afterEach(() => {
    asked = undefined;
    data.value = undefined;
});

test("nothing is read until the figure is pressed", async () => {
    const element = mount();
    expect(toValue(asked?.enabled)).toBe(false);
    element.querySelector(`button`)?.click();
    await Promise.resolve();
    expect(toValue(asked?.enabled)).toBe(true);
});

test("the prompt is listed in the order the model reads it, then the first message's context, each title said once", async () => {
    data.value = PROMPT;
    const { dialog, titles, headings } = await openOn([{ title: `Map of this project`, text: `## Map of this project\n\nfive areas` }]);
    expect(headings).toEqual([`System prompt`, `Sent with your first message`]);
    expect(titles()).toEqual([`Intentic's own prompt`, ...PROMPT.prompt!.sections.map((section) => section.title), `Map of this project`]);
    // The row draws the title; the reading drops the section's own copy of it.
    for (const [title, words] of [
        [`Who this turn is acting as`, `You are acting as Studio.`],
        [`Map of this project`, `five areas`],
    ] as const) {
        const row = [...dialog.querySelectorAll<HTMLButtonElement>(`button[aria-expanded]`)].find((button) => button.textContent?.includes(title))!;
        row.click();
        await waitFor(() => expect(dialog.textContent).toContain(words));
        expect(dialog.textContent?.split(title)).toHaveLength(2);
    }
});

// On a fresh start's divider the question is what the agent still knows, so its answer leads and stands open.
describe("where a conversation started fresh", () => {
    const MAP: TurnNote = { title: `Map of this project`, text: `## Map of this project\n\nfive areas` };
    const SUMMARY: TurnNote = { title: `Summary of the conversation so far`, text: `## Requests\n\nMake the parser faster.`, carries: `summary` };
    const MESSAGES: TurnNote = { title: `Latest messages`, text: `User: And the lexer?`, carries: `messages` };

    it("leads with what was carried over, the summary open and whole", async () => {
        const { dialog, headings, titles } = await openOn([MAP, SUMMARY, MESSAGES], true);
        expect(headings).toEqual([`Carried over`, `Added by your sandbox`, `System prompt`]);
        expect(titles(`="true"`)).toEqual([SUMMARY.title]);
        // The summary's first heading is its own section, not a repeat of the row's title.
        await waitFor(() => expect(dialog.textContent).toContain(`Requests`));
    });

    it("opens the latest messages where no model wrote a summary", async () => {
        expect((await openOn([MAP, MESSAGES], true)).titles(`="true"`)).toEqual([MESSAGES.title]);
    });
});
