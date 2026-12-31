import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { IntenticApi } from "@intentic/extension-api";
import type { VisitorChat } from "../wire";

// One visitor's conversation against a fake host: who has the chat, what changes that, and that somebody writing in it is
// never overtaken by the agent.

await import("@intentic/testing/bun-vue");
const { createApp, h, computed, nextTick } = await import("vue");
const { QueryClient, useQuery, VueQueryPlugin } = await import("@tanstack/vue-query");
const { default: PrimeVue } = await import("primevue/config");
const { Icon } = await import("@intentic/extension-ui");
const { registerExtensionMessages } = await import("@intentic/extension-ui/i18n");
const { extensionIdOf } = await import("@intentic/extension-manifest");
const { manifest } = await import("../manifest.js");
const { messages } = await import("../i18n.js");
await registerExtensionMessages(extensionIdOf(manifest), messages);
const { bindHost } = await import("../host");
const { default: VisitorConversation } = await import("./VisitorConversation.vue");

const ID = `webchat:chat:4f1c`;
const NOW = Date.now();
const CHAT: VisitorChat = {
    id: ID, chat: `chat`, name: `Ann`, site: `https://shop.example`, startedAt: NOW, lastAt: NOW, last: { from: `visitor`, text: `Do you ship?` },
    answers: `person`, held: false, waiting: true, unread: 1, agentAt: NOW + 42_000, writing: false, failed: false,
    messages: [{ seq: 1, at: NOW, from: `visitor`, text: `Do you ship?` }],
};

const checkVisibility = Object.getOwnPropertyDescriptor(Element.prototype, `checkVisibility`);
let unmount: (() => void) | undefined;
beforeEach(() => {
    Object.defineProperty(Element.prototype, `checkVisibility`, { configurable: true, value: () => true });
});
afterEach(() => {
    unmount?.();
    unmount = undefined;
    if (checkVisibility === undefined) {
        Reflect.deleteProperty(Element.prototype, `checkVisibility`);
    } else {
        Object.defineProperty(Element.prototype, `checkVisibility`, checkVisibility);
    }
});

// The backend with one chat, moved by each press as the real one moves it.
const mount = async (first: VisitorChat = CHAT) => {
    let chat = first;
    const pressed: string[] = [];
    const press = (verb: string, body: { readonly text?: string }): VisitorChat => {
        const { agentAt: _stopped, ...rest } = chat;
        switch (verb) {
            case `take`:
                return { ...rest, held: true, answers: `person`, waiting: true, writing: false };
            case `hand`:
                return { ...rest, held: true, answers: `agent`, waiting: false, writing: true };
            case `reply`:
                return { ...rest, held: true, waiting: false, unread: 0, messages: [...chat.messages, { seq: 2, at: NOW, from: `person`, text: body.text ?? ``, by: `Sam` }] };
            default:
                return { ...chat, unread: 0 };
        }
    };
    const api = {
        sandbox: {
            tier: () => `owner`,
            key: (...parts: string[]) => parts,
            query: (spec: { queryKey: readonly unknown[]; queryFn: () => Promise<VisitorChat> }) => {
                const query = useQuery({ queryKey: [...spec.queryKey], queryFn: spec.queryFn });
                return { query, loaded: computed(() => (query.data.value === undefined ? { state: `idle` } : { state: `ready`, data: query.data.value, refreshing: false, refreshError: undefined })) };
            },
        },
        links: { agent: (id: string) => id },
        href: (id: string) => `/agents/${id}`,
        navigate: () => undefined,
        backend: {
            json: async (path: string, init?: RequestInit) => {
                const verb = path.split(`/`)[2];
                if (init?.method === `POST` && verb !== undefined) {
                    pressed.push(verb);
                    chat = press(verb, JSON.parse(String(init.body)));
                }
                return structuredClone(chat);
            },
        },
    };
    // SAFETY: the view reads these members of its host and no other; one it asks for beyond them throws in the test.
    bindHost(api as unknown as IntenticApi);
    const root = document.createElement(`div`);
    document.body.append(root);
    const app = createApp({ render: () => h(VisitorConversation, { input: { contact: ID } }) });
    app.use(PrimeVue).use(VueQueryPlugin, { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) });
    app.component(`Icon`, Icon);
    app.directive(`tooltip`, {});
    app.mount(root);
    unmount = () => {
        app.unmount();
        root.remove();
    };
    const find = <E extends HTMLElement>(selector: string): E | null => root.querySelector<E>(selector);
    await waitFor(() => expect(find(`[data-standing]`)).not.toBeNull());
    const type = async (text: string): Promise<void> => {
        const field = find<HTMLTextAreaElement>(`[data-reply] textarea`);
        if (field === null) {
            throw new Error(`nowhere to write: ${root.textContent}`);
        }
        field.value = text;
        field.dispatchEvent(new Event(`input`));
        await nextTick();
    };
    const standing = () => find(`[data-standing]`)?.dataset[`standing`];
    return { find, type, standing, pressed, root };
};

test(`a chat the agent is about to answer counts down, is read once it is on screen, and is the reader's from the first letter`, async () => {
    const { type, standing, pressed, find } = await mount();
    expect(standing()).toBe(`counting`);
    expect(find(`[data-standing]`)?.textContent).toMatch(/The agent answers in 0:4\d\./);
    await waitFor(() => expect(pressed).toEqual([`read`]));
    await type(`W`);
    await waitFor(() => expect(standing()).toBe(`person`));
    await type(`We do.`);
    expect(pressed).toEqual([`read`, `take`]);
    find<HTMLFormElement>(`[data-reply]`)?.dispatchEvent(new Event(`submit`, { cancelable: true }));
    await waitFor(() => expect(find(`[data-from="person"]`)?.textContent).toContain(`We do.`));
    expect(find(`[data-from="person"]`)?.textContent).toContain(`Sam`);
    expect(find<HTMLTextAreaElement>(`[data-reply] textarea`)?.value).toBe(``);
});

test(`the press beside who has the chat hands it to the other, and the agent's is taken the same way`, async () => {
    const { agentAt: _none, ...person } = CHAT;
    const { find, standing, pressed } = await mount({ ...person, unread: 0 });
    expect(standing()).toBe(`person`);
    find<HTMLButtonElement>(`[data-hands-over]`)?.click();
    await waitFor(() => expect([standing(), find<HTMLButtonElement>(`[data-hands-over]`)?.disabled]).toEqual([`writing`, false]));
    find<HTMLButtonElement>(`[data-hands-over]`)?.click();
    await waitFor(() => expect(standing()).toBe(`person`));
    expect(pressed).toEqual([`hand`, `take`]);
});

test(`handing the chat over from inside the message box sends nothing written there, and keeps it`, async () => {
    const { agentAt: _none, ...person } = CHAT;
    const { find, type, standing, pressed } = await mount({ ...person, unread: 0 });
    await type(`We do, and`);
    const handsOver = find<HTMLButtonElement>(`[data-reply] [data-hands-over]`);
    handsOver?.click();
    await waitFor(() => expect(standing()).toBe(`writing`));
    expect(pressed).toEqual([`hand`]);
    expect(find<HTMLTextAreaElement>(`[data-reply] textarea`)?.value).toBe(`We do, and`);
});

test(`a chat behind another tab is not called read`, async () => {
    Object.defineProperty(Element.prototype, `checkVisibility`, { configurable: true, value: () => false });
    const { pressed } = await mount();
    await nextTick();
    expect(pressed).toEqual([]);
});
