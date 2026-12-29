import type { BrowsingEntry, BrowsingForgetInput } from "@intentic/sandbox-contract/schemas/browsing";
import { unstubbed } from "@intentic/testing";
import { nextTick, ref } from "vue";
import { inSetup, provided } from "../../../testing/inSetup";
import { NO_MARKS } from "../bookmarks/bookmarkTree";
import { BROWSING_SOURCE, type BrowsingSource } from "./browsingSource";
import type { TabCandidate } from "./rank";
import { useOmniboxField } from "./useOmniboxField";

// The address bar's keys over a real field: what it shows, what it selects, and what Enter sends.

const NOW = 1_790_000_000_000;
const page = (url: string, frecency: number, title?: string): BrowsingEntry => {
    const entry: BrowsingEntry = { url, visits: 1, typed: 1, last: NOW, frecency };
    return title === undefined ? entry : { ...entry, title };
};

const HISTORY = [
    page(`http://192.168.0.168/`, 600, `FRITZ!Box`),
    page(`https://github.com/`, 900, `GitHub`),
    page(`https://github.com/intentic`, 300, `intentic`),
];

let profiles = 0;

const mountField = (address = `https://example.com/`, tabs: readonly TabCandidate[] = []) => {
    const said: string[] = [];
    const value = ref(address);
    const forgotten: BrowsingForgetInput[] = [];
    const source = unstubbed<BrowsingSource>(`source`, {
        history: async (profile) => ({ profile, cursor: `c.1`, full: true, entries: HISTORY, removed: [], terms: [], profiles: [profile] }),
        forget: async (input) => {
            forgotten.push(input);
            return 1;
        },
        suggest: async (q) => ({ q, suggestions: [] }),
    });
    const input = document.createElement(`input`);
    document.body.append(input);
    profiles += 1;
    const { result, stop } = inSetup(
        () =>
            useOmniboxField({
                value,
                editable: ref(true),
                // A profile of its own per field: the held history is shared by profile across a sandbox.
                profile: ref(`_field-${profiles}`),
                engine: ref(`brave` as const),
                tabs: ref(tabs),
                marks: ref(NO_MARKS),
                input: ref(input),
                submit: (url) => said.push(`submit ${url}`),
                switchTab: (tab) => said.push(`switch ${tab.session}/${tab.pageId}`),
                commands: ref([{ id: `history`, name: `History`, icon: `history` as const }]),
                run: (command) => said.push(`run ${command.id}`),
                returning: true,
                cancel: () => said.push(`cancel`),
            }),
        { provides: [provided(BROWSING_SOURCE, source)] },
    );
    const settle = async (): Promise<void> => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        await nextTick();
    };
    const type = (text: string, inputType = `insertText`): void => {
        input.value = text;
        input.setSelectionRange(text.length, text.length);
        result.onInput(new InputEvent(`input`, { inputType }));
    };
    const press = (key: string, init: KeyboardEventInit = {}): KeyboardEvent => {
        const event = new KeyboardEvent(`keydown`, { key, cancelable: true, ...init });
        result.onKeydown(event);
        return event;
    };
    const focus = async (): Promise<void> => {
        result.onFocus();
        await settle();
    };
    const unmount = (): void => {
        stop();
        input.remove();
    };
    return { field: result, value, input, said, forgotten, type, press, focus, settle, stop: unmount };
};

test("typing a host's first digits completes it inline with the rest selected, and Enter goes there", async () => {
    const box = mountField();
    await box.focus();
    box.type(`19`);
    expect(box.input.value).toBe(`192.168.0.168`);
    expect([box.input.selectionStart, box.input.selectionEnd]).toEqual([2, 13]);
    expect(box.field.open.value).toBe(true);
    box.press(`Enter`);
    expect(box.said).toEqual([`submit http://192.168.0.168/`]);
    box.stop();
});

test("text typed over the whole field completes from itself, not from what it replaced", async () => {
    const box = mountField();
    await box.focus();
    box.type(`192`);
    box.type(`192`, `deleteContentBackward`);
    // Select all, then "g": the field holds only the "g".
    box.type(`g`);
    expect(box.input.value).toBe(`github.com`);
    expect([box.input.selectionStart, box.input.selectionEnd]).toEqual([1, 10]);
    box.stop();
});

test("a deletion takes the completion away without completing again", async () => {
    const box = mountField();
    await box.focus();
    box.type(`gi`);
    expect(box.input.value).toBe(`github.com`);
    box.type(`gi`, `deleteContentBackward`);
    expect(box.input.value).toBe(`gi`);
    box.press(`Enter`);
    expect(box.said).toEqual([`submit https://search.brave.com/search?q=gi`]);
    box.stop();
});

test("Tab keeps the completion as typed; ↓ walks the rows, showing each; Escape steps back, then gives up", async () => {
    const box = mountField();
    await box.focus();
    box.type(`gi`);
    expect(box.press(`Tab`).defaultPrevented).toBe(true);
    expect(box.input.value).toBe(`github.com`);
    box.press(`ArrowDown`);
    expect(box.field.highlight.value).toBe(1);
    expect(box.input.value).toBe(`github.com/intentic`);
    box.press(`Escape`);
    expect(box.field.open.value).toBe(false);
    expect(box.input.value).toBe(`github.com`);
    box.press(`Escape`);
    expect(box.said).toEqual([`cancel`]);
    box.stop();
});

test("Shift+Delete forgets the highlighted page from history", async () => {
    const box = mountField();
    await box.focus();
    box.type(`github.com/`);
    box.press(`ArrowDown`);
    const row = box.field.rows.value[box.field.highlight.value];
    expect(row?.kind === `history` ? row.url : undefined).toBe(`https://github.com/intentic`);
    expect(box.press(`Delete`, { shiftKey: true }).defaultPrevented).toBe(true);
    await box.settle();
    expect(box.forgotten).toEqual([{ profile: expect.stringMatching(/^_field-/), forget: { kind: `urls`, urls: [`https://github.com/intentic`] } }]);
    box.stop();
});

test("an open tab is switched to rather than opened again", async () => {
    const box = mountField(`https://example.com/`, [{ session: `browser-own`, pageId: `p3`, url: `https://vuejs.org/`, title: `Vue.js` }]);
    await box.focus();
    box.type(`vue`, `deleteContentBackward`);
    const at = box.field.rows.value.findIndex((row) => row.kind === `tab`);
    expect(at).toBe(1);
    const row = box.field.rows.value[at];
    if (row !== undefined) {
        box.field.choose(row);
    }
    expect(box.said).toEqual([`switch browser-own/p3`]);
    box.stop();
});

test("an address gone to in the tick it was typed in is what the field shows", async () => {
    const box = mountField(``);
    await box.focus();
    box.type(`https://second.example/a`);
    await box.settle();
    box.press(`Enter`);
    box.value.value = `https://second.example/a`;
    await box.settle();
    expect(box.said).toEqual([`submit https://second.example/a`]);
    expect(box.input.value).toBe(`https://second.example/a`);
    box.stop();
});

test("an address nobody typed over follows its page while it has the keyboard, and one being typed stays", async () => {
    const box = mountField();
    box.value.value = ``;
    await box.focus();
    box.value.value = `file:///C:/ticket.pdf`;
    await box.settle();
    expect(box.input.value).toBe(`file:///C:/ticket.pdf`);
    expect([box.input.selectionStart, box.input.selectionEnd]).toEqual([0, 21]);
    box.type(`zzz`);
    box.value.value = `file:///C:/other.pdf`;
    await box.settle();
    expect(box.input.value).toBe(`zzz`);
    box.stop();
});

test("Enter on the address of an open tab goes back to it, and on the row under it opens it again", async () => {
    const box = mountField(`https://example.com/`, [{ session: ``, pageId: `4`, url: `https://github.com/`, title: `GitHub` }]);
    for (const [down, said] of [
        [0, `switch /4`],
        [1, `submit https://github.com/`],
    ] as const) {
        await box.focus();
        box.type(`gi`);
        expect(box.input.value).toBe(`github.com`);
        Array.from({ length: down }).forEach(() => box.press(`ArrowDown`));
        box.press(`Enter`);
        expect(box.said.at(-1)).toBe(said);
    }
    box.stop();
});

test("Enter on a sum copies what it comes to, and leaves that in the field to go on with", async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, `clipboard`, { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } });
    const box = mountField();
    await box.focus();
    box.type(`1200 * 3`);
    expect(box.field.rows.value[0]).toMatchObject({ kind: `sum`, sum: `3,600` });
    box.press(`Enter`);
    await box.settle();
    expect([copied, box.said, box.input.value, box.field.open.value]).toEqual([[`3600`], [], `3600`, false]);
    expect([box.input.selectionStart, box.input.selectionEnd]).toEqual([0, 4]);
    box.stop();
});

test("something the browser does is run once it is picked", async () => {
    const box = mountField();
    await box.focus();
    box.type(`hist`);
    box.press(`ArrowDown`);
    expect(box.input.value).toBe(`hist`);
    box.press(`Enter`);
    expect(box.said).toEqual([`run history`]);
    box.stop();
});
