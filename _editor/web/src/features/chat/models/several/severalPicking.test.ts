// The chat's picker over a real new chat: what its rows' marks do to the set, what is said of it, and which start the
// footer sets up. The list itself is ModelPicker.test.ts's.
import "@intentic/testing/dom";
import { defineComponent, h, nextTick, shallowRef } from "vue";
import { Conversation } from "../../../../models/conversations/session/conversation";
import type { RowStart } from "../../../../models/conversations/session/picks/severalStarts";
import { startsOf } from "../../../../models/conversations/session/picks/severalStarts";
import { mounting } from "../../../../testing/mounting";

interface List {
    readonly startOf?: (entry: { readonly provider: string; readonly value: string }) => RowStart;
    readonly onAlso: (entry: { readonly provider: string; readonly value: string }) => void;
    readonly onPick: (entry: { readonly provider: string; readonly value: string }) => void;
}
const list = shallowRef<List>();
jest.doMock(`../ModelPicker.vue`, () => ({
    default: defineComponent({
        inheritAttrs: false,
        setup: (_props, { slots, attrs }) => {
            return () => {
                // SAFETY: the stub keeps what ChatModelPicker bound, which this names.
                list.value = attrs as Partial<List> as List;
                return h(`div`, slots[`footer`]?.());
            };
        },
    }),
}));
// The footer's own parts are its own suites'; here only whose settings it is on.
const footer = shallowRef<Conversation>();
jest.doMock(`../ChatPickerFooter.vue`, () => ({
    default: defineComponent({
        props: { conversation: { type: Conversation, required: true }, effortRow: Boolean },
        setup: (props) => () => {
            footer.value = props.conversation;
            return h(`i`, { "data-effort": props.effortRow });
        },
    }),
}));
const { default: ChatModelPicker } = await import("../ChatModelPicker.vue");

const OPUS = { provider: `claude`, value: `claude-opus-5-5` };
const GPT = { provider: `codex`, value: `gpt-5-6` };
const GROK = { provider: `grok`, value: `grok-4` };
const KIMI = { provider: `kimi`, value: `kimi-k3` };

const mount = mounting();
const open = (chat = new Conversation()) => {
    chat.selection.apply({ kind: `selectModel`, pick: OPUS });
    const selected = jest.fn();
    const element = mount(ChatModelPicker, { conversation: chat, onSelected: selected });
    const chips = (): string[] => [...element.querySelectorAll(`[data-start]`)].map((chip) => chip.textContent!.trim());
    const press = async (label: string): Promise<void> => {
        element.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click();
        await nextTick();
    };
    const also = async (entry: typeof GPT): Promise<void> => {
        list.value!.onAlso(entry);
        await nextTick();
    };
    return { chat, element, selected, chips, press, also };
};
const modelsOf = (chat: Conversation): readonly string[] => startsOf(chat).map(({ selection }) => selection.model.value);

it(`says nothing of a set while one model is picked, and closes on a plain pick as ever`, async () => {
    const { chat, element, selected } = open();
    expect(element.querySelector(`[data-several]`)).toBeNull();
    expect(element.querySelector(`[data-effort]`)?.getAttribute(`data-effort`)).toBe(`false`);
    list.value!.onPick(GPT);
    await nextTick();
    expect([modelsOf(chat), selected.mock.calls.length]).toEqual([[GPT.value], 1]);
});

it(`stays open on an added model, says how many start and on what, and sets up the one just added`, async () => {
    const { chat, element, selected, chips, also } = open();
    await also(GPT);
    expect(element.querySelector(`[data-several]`)?.textContent).toContain(`Starts 2 chats`);
    expect(chips()).toHaveLength(2);
    expect(footer.value).toBe(startsOf(chat)[1]!);
    expect(element.querySelector(`[data-effort]`)?.getAttribute(`data-effort`)).toBe(`true`);
    await also(GROK);
    await also(KIMI);
    expect(element.querySelector(`[data-several]`)?.textContent).toContain(`4 at most`);
    expect([modelsOf(chat).length, selected.mock.calls.length]).toEqual([4, 0]);
});

it(`goes to a start's settings by its chip, takes one out by its ×, and is one model again after the last`, async () => {
    const { chat, element, press, also } = open();
    await also(GPT);
    await also(GROK);
    element.querySelector<HTMLButtonElement>(`[data-start] button[aria-pressed]`)!.click();
    await nextTick();
    expect(footer.value).toBe(chat);
    const drops = [...element.querySelectorAll<HTMLButtonElement>(`button[aria-label^="Don't start on"]`)].map((button) => button.getAttribute(`aria-label`)!);
    await press(drops[2]!);
    await press(drops[0]!);
    expect(modelsOf(chat)).toEqual([GPT.value]);
    expect(element.querySelector(`[data-several]`)).toBeNull();
});

it(`takes one model alone in a chat under way`, async () => {
    const chat = new Conversation();
    chat.transcript.append({ role: `user`, text: `hi` });
    open(chat);
    expect(list.value!.startOf).toBeUndefined();
});
