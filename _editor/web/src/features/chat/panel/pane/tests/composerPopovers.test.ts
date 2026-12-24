import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { computed, nextTick, ref } from "vue";
import * as catalogOriginal from "../../../../../models/conversations/accounts/useChat-catalog";
import type { LocalCommandName } from "../../../../../models/conversations/commands/slashCommands";
import { inSetup } from "../../../../../testing/inSetup";
import { runningTurn } from "../../../../../testing/runningTurn";

// Pins the two lists over the composer: what an `@` at the caret offers and withholds, what a pick writes into the
// draft and where the caret lands, and what a leading `/` lists and runs.

const ensureProviderCommands = jest.fn(async (_target: string) => undefined);
const loadAllProviderModels = jest.fn(async () => undefined);
jest.doMock("../../../../../models/conversations/accounts/useChat-catalog", () => ({
    ...catalogOriginal,
    ensureProviderCommands,
    loadAllProviderModels,
}));

const { useComposerPopovers } = await import("../composerPopovers");
const { Conversation } = await import("../../../../../models/conversations/session/conversation");
const { conversationView } = await import("../../../../../models/conversations/panel/useChat-view");
const { slashRows } = await import("../../../../../models/conversations/commands/slashCommands");

let stop: () => void = () => {};
// `ours` names the composer's own commands this reader is offered beside the provider's.
const composerOf = (ours: readonly LocalCommandName[] = []) => {
    const chat = new Conversation(`c1`);
    const view = conversationView(computed(() => chat));
    const host = {
        view,
        grow: jest.fn(),
        pickRole: jest.fn(),
        steered: ref(false),
        isGuest: ref(false),
        commands: computed(() => slashRows(new Set(ours), view.availableCommands.value)),
        input: ref<HTMLTextAreaElement | null>(document.body.appendChild(document.createElement(`textarea`))),
        roles: ref([
            {
                id: `backend`,
                label: `Backend`,
                capabilities: [],
            },
        ]),
        placement: {
            remote: ref(false),
            shown: ref(true),
            runners: ref([]),
        },
        later: {
            offered: ref(true),
            targets: ref([
                {
                    id: `brave-otter`,
                    title: `Fix the login bug`,
                },
            ]),
            open: jest.fn(),
        },
        landing: {
            offered: ref(true),
            lands: ref(false),
            set: jest.fn(),
        },
    };
    const run = inSetup(() => useComposerPopovers(host));
    stop = run.stop;
    const lists = run.result;
    return {
        chat,
        host,
        lists,
        type: async (text: string): Promise<void> => {
            chat.draft.value = text;
            lists.caret.value = text.length;
            await nextTick();
        },
        pick: async (choice: Parameters<typeof lists.pickMention>[0]): Promise<[string, string | undefined]> => {
            lists.pickMention(choice);
            await nextTick();
            return [chat.draft.value, lists.flashed.value];
        },
        names: (): string[] => lists.commandMatches.value.map((command) => command.name),
    };
};

afterEach(() => {
    stop();
    document.body.replaceChildren();
    ensureProviderCommands.mockClear();
    loadAllProviderModels.mockClear();
    resetSandboxScope();
});

describe(`the @ list`, () => {
    it(`opens at a token under the caret, stays dismissed until the token changes, and never opens for a guest`, async () => {
        const { host, lists, type } = composerOf();
        await type(`look at @sr`);
        expect([lists.activeMention.value?.query, lists.mentionOpen.value]).toEqual([`sr`, true]);
        lists.popoverDismissed.value = true;
        expect(lists.mentionOpen.value).toBe(false);
        await type(`look at @src`);
        expect(lists.mentionOpen.value).toBe(true);
        host.isGuest.value = true;
        expect(lists.mentionOpen.value).toBe(false);
    });

    it(`reads every provider's catalog once per opening, and none for a list that offers no models`, async () => {
        const { host, lists, type } = composerOf();
        await type(`@comp`);
        await type(`@compo`);
        expect(loadAllProviderModels).toHaveBeenCalledTimes(1);
        lists.popoverDismissed.value = true;
        await nextTick();
        await type(`@composer`);
        expect(loadAllProviderModels).toHaveBeenCalledTimes(2);
        await type(``);
        host.steered.value = true;
        await type(`@src`);
        expect(loadAllProviderModels).toHaveBeenCalledTimes(2);
    });

    it(`offers what the row's pills offer, and withholds what they refuse`, () => {
        const { chat, host, lists } = composerOf();
        const offered = (): string =>
            Object.entries(lists.quickSources.value)
                .flatMap(([kind, source]) => (source === undefined ? [] : [kind]))
                .join(` `);
        expect(offered()).toBe(`role sandbox model effort send land`);
        // Auto owns the effort question, on the fresh chat whose first send it reads.
        chat.selection.apply({ kind: `set`, picks: { auto: true } });
        expect(offered()).toBe(`role sandbox model send land`);
        // Placement latches once the board has seen the chat, and by then Auto has nothing left to answer.
        chat.registered.value = true;
        expect(offered()).toBe(`role model effort send land`);
        host.later.offered.value = false;
        host.landing.offered.value = false;
        expect(offered()).toBe(`role model effort`);
        host.steered.value = true;
        expect([offered(), lists.filesOffered.value]).toEqual([``, true]);
        // Another box's chat: its files and roles are that box's.
        host.steered.value = false;
        host.placement.remote.value = true;
        expect([offered(), lists.filesOffered.value]).toEqual([`model effort`, false]);

        runningTurn(chat.turn);
        expect(lists.quickSources.value.model?.entries.every((entry) => entry.provider === chat.selection.provider.value)).toBe(true);
    });
});

describe(`an @ pick`, () => {
    const row = { label: ``, detail: undefined, current: false };

    it(`writes a file as its @path and lands the caret after it`, async () => {
        const { host, lists, type, pick } = composerOf();
        await type(`look at @sr`);
        expect(await pick({ kind: `file`, key: `src/app.ts`, path: `src/app.ts` })).toEqual([`look at @src/app.ts `, undefined]);
        expect([lists.caret.value, document.activeElement === host.input.value]).toEqual([`look at @src/app.ts `.length, true]);
    });

    it(`of a setting goes through that setting's own setter, leaves no text, and pulses its pill`, async () => {
        const { chat, host, type, pick } = composerOf();
        await type(`@eff`);
        expect(await pick({ ...row, kind: `effort`, key: `effort:low`, value: `low` })).toEqual([``, `effort`]);
        expect(chat.selection.effortPick.value).toBe(`low`);
        await type(`@land:`);
        expect(await pick({ ...row, kind: `land`, key: `land:on`, on: true })).toEqual([``, `land`]);
        expect(host.landing.set.mock.calls).toEqual([[true]]);
        await type(`@back`);
        expect(await pick({ ...row, kind: `role`, key: `role:backend`, id: `backend` })).toEqual([``, `role`]);
        expect(host.pickRole.mock.calls).toEqual([[`backend`]]);
    });

    it(`books the next message for a time or another agent's land, takes it back, or opens the panel for a date`, async () => {
        const { chat, host, type, pick } = composerOf();
        const send = async (to: { kind: `at`; at: number } | { kind: `after`; conversationId: string } | `now` | `custom`) => {
            await type(`ship it @send:x`);
            expect(await pick({ ...row, kind: `send`, key: `send`, to })).toEqual([`ship it `, to === `custom` ? expect.anything() : `later`]);
            return chat.sendLater.value;
        };
        expect(await send({ kind: `at`, at: 9_000 })).toEqual({ kind: `at`, at: 9_000 });
        expect(await send({ kind: `after`, conversationId: `brave-otter` })).toEqual({ kind: `after`, conversationId: `brave-otter` });
        expect(await send(`now`)).toBeUndefined();
        expect(await send(`custom`)).toBeUndefined();
        expect(host.later.open).toHaveBeenCalledTimes(1);
    });
});

describe(`the / list`, () => {
    // Claude Code publishes forty-odd commands; its reviewer would otherwise sit past the popover's eighth row.
    it(`leads with the harness's own reviewer, and lists what the first word could still become`, async () => {
        const { chat, lists, type, names } = composerOf();
        chat.availableCommands.value = [`compact`, `commit`, `code-review`, `todo`].map((name) => ({ name, description: `` }));
        await type(`/`);
        expect(names()).toEqual([`code-review`, `compact`, `commit`, `todo`]);
        await type(`/co`);
        expect([lists.commandOpen.value, names()]).toEqual([true, [`code-review`, `compact`, `commit`]]);
        // It runs only once its whole first word is one.
        await type(`/com this`);
        expect(lists.commandRun.value).toBeUndefined();
        await type(`/commit this`);
        expect(lists.commandRun.value?.name).toBe(`commit`);

        chat.draft.value = `/ the auth module`;
        lists.caret.value = 1;
        lists.pickCommand(`commit`);
        await nextTick();
        expect([chat.draft.value, lists.caret.value]).toEqual([`/commit the auth module`, `/commit `.length]);
    });

    // A guest is not offered `/model`, and the CLI's own must not stand in for it: that one switches the model a guest was
    // handed for the rest of its session.
    it(`never lists an agent's built-in under one of the composer's names, offered or not`, async () => {
        const { chat, lists, type, names } = composerOf([`help`]);
        chat.availableCommands.value = [`model`, `heapdump`, `simplify`].map((name) => ({ name, description: ``, builtin: true }));
        await type(`/`);
        expect(names()).toEqual([`help`, `simplify`]);
        await type(`/model sonnet`);
        expect(lists.commandRun.value).toBeUndefined();
    });

    it(`offers the composer's own beside the provider's, a typed alias naming its command`, async () => {
        const { chat, lists, type, names } = composerOf([`usage`, `context`]);
        chat.availableCommands.value = [`compact`, `context`].map((name) => ({ name, description: ``, builtin: true }));
        await type(`/c`);
        expect(names()).toEqual([`usage`, `context`, `compact`]);
        await type(`/cost`);
        expect([names(), lists.commandRun.value?.local]).toEqual([[`usage`], `usage`]);
    });

    it(`asks for the provider's commands only while this composer has none of them`, async () => {
        const { chat, type } = composerOf([`help`]);
        expect(ensureProviderCommands.mock.calls).toEqual([[`claude`]]);
        chat.availableCommands.value = [{ name: `review`, description: `` }];
        await type(`/`);
        expect(ensureProviderCommands).toHaveBeenCalledTimes(1);
    });
});

it(`fills the box with a recalled message, its caret at the end and the lists closed over it`, async () => {
    const { chat, lists } = composerOf();
    lists.recallInto(`@src what changed`);
    await nextTick();
    expect([chat.draft.value, lists.caret.value, lists.mentionOpen.value]).toEqual([`@src what changed`, `@src what changed`.length, false]);
});
