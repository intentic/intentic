import "@intentic/testing/dom";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { computed, defineComponent, h, nextTick, ref, shallowRef, watchEffect } from "vue";
import type { MenuItem } from "primevue/menuitem";
import * as actualUi from "@intentic/ui";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import { errands } from "../../../../models/conversations/run/errands";
import { mounting } from "../../../../testing/mounting";

// The cut's menu: what each cut offers, what it withholds and why, and that going back takes two presses.

const forkAt = jest.fn();
const rewindTo = jest.fn(async () => true);
const beginEdit = jest.fn();
const openAgentConversation = jest.fn();
const START = {
    messages: [] as ChatMessage[],
    streaming: false,
    isolated: true,
    editing: undefined as ChatMessage | undefined,
    fleet: [] as { id: string; title: string; forkedFrom: { conversationId: string; index: number } }[],
};
let state = { ...START };
// What the ContextMenu was last handed: PrimeVue's overlay needs a layout jsdom does not have.
let model: MenuItem[] = [];

const realUi = { ...actualUi };
jest.doMock("@intentic/ui", () => ({
    ...realUi,
    useDevice: () => ({ mobile: ref(false) }),
    ContextMenu: defineComponent({
        props: { model: { type: Array, default: () => [] } },
        setup(props, { expose }) {
            watchEffect(() => (model = props.model as MenuItem[]));
            expose({ show: () => {}, hide: () => {} });
            return () => h(`div`);
        },
    }),
}));
jest.doMock("../../../../models/changes/useHistory", () => ({ invalidateWorkspace: jest.fn() }));
jest.doMock("../../../../models/conversations/panel/useChat-view", () => ({
    usePaneView: () => ({
        conversation: shallowRef({ conversationId: `c1`, transcript: { rewindTo, beginEdit }, isolated: computed(() => state.isolated) }),
        messages: computed(() => state.messages),
        streaming: computed(() => state.streaming),
        forkAt,
        editing: computed(() => state.editing),
    }),
}));
jest.doMock("../../../../models/conversations/panel/useChat-reveal", () => ({ openAgentConversation }));
jest.doMock("../../../../models/fleet/useAgents", () => ({ useAgents: () => ({ fleet: computed(() => state.fleet) }) }));

const { default: ChatForkCut } = await import("../ChatForkCut.vue");

const mount = mounting();
const openAt = async (cut: number): Promise<HTMLElement> => {
    const element = mount(ChatForkCut, { cut }, { plugins: [(app) => app.use(VueQueryPlugin, { queryClient: new QueryClient() })] });
    element.querySelector(`button`)!.click();
    await nextTick();
    return element;
};
const press = async (label: string): Promise<void> => {
    realUi.menuPresses(model).find((item) => String(item.label).startsWith(label))!.command!({ originalEvent: new Event(`click`), item: {} });
    await nextTick();
};
// The rows by name, one that cannot be pressed in brackets.
const rows = async (cut: number, over: Partial<typeof START> = {}): Promise<string[]> => {
    Object.assign(state, over);
    await openAt(cut);
    return model.filter((item) => item.separator !== true).map((item) => (item.disabled === true ? `(${String(item.label)})` : String(item.label)));
};

const prompt = (id: number, over: Partial<ChatMessage> = {}): ChatMessage => ({ id, role: `user`, text: `prompt ${id}`, rewindIndex: id, ...over });
const answer = (id: number): ChatMessage => ({ id, role: `assistant`, text: `answer` });
const talk = [prompt(0), answer(1), prompt(2), answer(3)];
// The daemon holds no saved files for the second prompt.
const unsaved = [prompt(0), answer(1), prompt(2, { rewindIndex: undefined }), answer(3)];
const errand = [prompt(0), answer(1), prompt(2, { text: `${errands().landConflict.opening}\n\nroot: two files` }), answer(3)];

const EDIT = `Edit this message`;
const CHAT_ONLY = `Fork chat only`;
const REWIND = `Rewind this chat`;

beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    state = { ...START, messages: talk };
});
afterEach(() => jest.useRealTimers());

it.each<[string, number, Partial<typeof START>, string[]]>([
    [`every way back where the files of that moment are kept`, 2, {}, [EDIT, `Fork`, CHAT_ONLY, REWIND]],
    [`the chat alone where they are not`, 2, { messages: unsaved }, [`(${EDIT})`, `(Fork)`, CHAT_ONLY, `(${REWIND})`]],
    [`the chat alone while a turn holds the files`, 2, { streaming: true }, [`(${EDIT})`, `(Fork)`, CHAT_ONLY, `(${REWIND})`]],
    [`one fork where the chat shares the workspace, a running turn or not`, 2, { isolated: false, streaming: true }, [`(${EDIT})`, `Fork`, `(${REWIND})`]],
    [`no fork of nothing at the head`, 0, {}, [EDIT, `Fork`, REWIND]],
    [`no fork at all at a shared chat's head`, 0, { isolated: false }, [EDIT, REWIND]],
    [`the whole conversation past its end`, 4, {}, [`Fork the whole conversation`]],
    [`no edit above the agent's own words`, 1, {}, [`(Fork)`, CHAT_ONLY, `(${REWIND})`]],
    [`no edit of an errand, whose words the app wrote`, 2, { messages: errand }, [`Fork`, CHAT_ONLY, REWIND]],
    [`no edit of the message already being edited`, 2, { editing: talk[2] }, [`Fork`, CHAT_ONLY, REWIND]],
])(`offers %s`, async (_what, cut, over, expected) => {
    expect(await rows(cut, over)).toEqual(expected);
});

it(`says why the files cannot come back`, async () => {
    const fork = () => model.find((item) => item.label === `Fork`);
    await rows(2, { messages: unsaved });
    expect(fork()).toMatchObject({ hint: expect.stringContaining(`No saved state`) });
    await rows(2, { messages: talk, streaming: true });
    expect(fork()).toMatchObject({ hint: expect.stringContaining(`turn`) });
});

it(`forks with the files each row names, and arms an edit rather than sending one`, async () => {
    await openAt(2);
    await press(`Fork`);
    await press(CHAT_ONLY);
    await press(EDIT);
    expect(beginEdit.mock.calls).toEqual([[talk[2]]]);
    state.isolated = false;
    await openAt(2);
    await press(`Fork`);
    await openAt(4);
    await press(`Fork the whole conversation`);
    expect(forkAt.mock.calls).toEqual([[2, `then`], [2, `now`], [2, `now`], [4, `now`]]);
    expect(rewindTo).not.toHaveBeenCalled();
});

it(`goes back only on a second press within four seconds, naming what it would drop`, async () => {
    await openAt(2);
    await press(`Rewind`);
    expect(model.at(-1)?.label).toContain(`2 messages`);
    jest.advanceTimersByTime(4000);
    await nextTick();
    expect(model.at(-1)?.label).toBe(REWIND);
    await press(`Rewind`);
    expect(rewindTo).not.toHaveBeenCalled();
    await press(`Click again`);
    expect(rewindTo.mock.calls).toEqual([[talk[2]]] as never);
});

it(`names the forks taken from exactly this point, and opens them`, async () => {
    const fork = (id: string, conversationId: string, index: number) => ({ id, title: `Fork ${id}`, forkedFrom: { conversationId, index } });
    state.fleet = [fork(`a`, `c1`, 2), fork(`b`, `c1`, 4), fork(`c`, `other`, 2), fork(`d`, `c1`, 2)];
    expect((await rows(2)).slice(4)).toEqual([`Forks`]);
    expect(model.at(-1)?.items?.map((item) => item.label)).toEqual([`Fork a`, `Fork d`]);
    await press(`Fork d`);
    expect(openAgentConversation.mock.calls).toEqual([[state.fleet[3]]]);
    expect(await rows(0)).toHaveLength(3);
});
