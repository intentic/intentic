import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { AgentCommand } from "@intentic/sandbox-contract/events/requests";
import { t } from "@intentic/ui/i18n";
import { computed, nextTick, ref, shallowRef } from "vue";
import { activeSandboxId } from "../../../../../app/storage/activeSandbox";
import { NO_ATTENTION } from "../../../../../models/agent-status/agentStatus-lanes";
import type { AgentStanding } from "../../../../../models/agent-status/agentStatus-standing";
import { conversationView } from "../../../../../models/conversations/panel/useChat-view";
import { Conversation } from "../../../../../models/conversations/session/conversation";
import { inSetup } from "../../../../../testing/inSetup";
import { runningTurn } from "../../../../../testing/runningTurn";
import { inputHistoryFor } from "../../../drafts/inputHistory";
import { type PopoverList, useComposerKeys, useRecallRing } from "../composerKeys";

// Pins who gets each key in the composer (an open list, then recall, then Escape's ladder, then Enter), what a
// keystroke of the user's own ends, and which key the one hint slot teaches at each moment.

// A recall ring of its own per case: a ring keeps what it recorded for the page's lifetime.
let rings = 0;
const freshRing = (): string => `sb-keys-${(rings += 1)}`;
let stop: () => void = () => {};
// `card` is the board's card for the chat, where a case has one; the board's Stop for it is caught.
const keysOf = (card?: () => AgentStanding | undefined) => {
    const chat = new Conversation(`c1`);
    const stopCard = jest.fn(() => Promise.resolve());
    const open = ref<`mention` | `command`>();
    const command = ref<AgentCommand>();
    const live = ref(false);
    const spoken = ref<string>();
    const [typing, either] = [ref(false), ref(false)];
    const list = (): PopoverList => ({ move: jest.fn(), pickActive: jest.fn(() => true) });
    const host = {
        view: conversationView(
            computed(() => chat),
            card,
            stopCard,
        ),
        input: ref<HTMLTextAreaElement | null>(document.createElement(`textarea`)),
        history: shallowRef(inputHistoryFor(freshRing())),
        popovers: {
            mentionOpen: computed(() => open.value === `mention`),
            commandOpen: computed(() => open.value === `command`),
            popoverDismissed: ref(false),
            recallInto: jest.fn(),
            caret: ref(0),
            syncCaret: jest.fn(),
            commandRun: computed(() => command.value),
        },
        lists: {
            mention: ref<PopoverList>(list()),
            command: ref<PopoverList>(list()),
        },
        voice: {
            live: computed(() => live.value),
            quit: jest.fn(),
            slotHint: computed(() => spoken.value),
        },
        mobile: ref(false),
        grow: jest.fn(),
        dockAnswer: { typing: computed(() => typing.value), either: computed(() => either.value), read: jest.fn(), typed: jest.fn() },
        send: {
            continueKeyHint: ref<string>(),
            submit: jest.fn(),
            freshAgent: {
                offered: ref(false),
                start: jest.fn(() => false),
            },
        },
    };
    const run = inSetup(() => useComposerKeys(host));
    stop = run.stop;
    // A key as the textarea hears it; returns whether the composer claimed it.
    const press = (key: string, init: KeyboardEventInit = {}): boolean => {
        const event = new KeyboardEvent(`keydown`, { key, cancelable: true, ...init });
        run.result.onKeydown(event);
        return event.defaultPrevented;
    };
    const sent = (): [here: number, freshAgent: number] => [host.send.submit.mock.calls.length, host.send.freshAgent.start.mock.calls.length];
    return { chat, host, open, command, live, spoken, typing, either, press, sent, stopCard, keys: run.result };
};
afterEach(() => {
    stop();
    resetSandboxScope();
});

it(`gives an open list the arrows, Tab, Enter and Escape, but Enter only where it has a row to pick`, () => {
    const { host, open, command, press, sent } = keysOf();
    open.value = `mention`;
    expect([`ArrowDown`, `ArrowUp`, `Tab`, `Enter`, `Escape`].map((key) => press(key))).toEqual([true, true, true, true, true]);
    expect(host.lists.mention.value.move).toHaveBeenCalledTimes(2);
    expect(host.lists.mention.value.pickActive).toHaveBeenCalledTimes(2);
    expect([host.popovers.popoverDismissed.value, sent()]).toEqual([true, [0, 0]]);

    open.value = `command`;
    host.lists.command.value = { move: jest.fn(), pickActive: jest.fn(() => false) };
    expect(press(`Enter`, { shiftKey: true })).toBe(false);
    press(`Enter`);
    expect(sent()).toEqual([1, 0]);
    // The row the draft already names whole runs, rather than being written in again.
    const named = { move: jest.fn(), pickActive: jest.fn(() => true), active: () => `review` };
    host.lists.command.value = named;
    command.value = { name: `review`, description: `` };
    press(`Enter`);
    expect([sent(), named.pickActive.mock.calls.length]).toEqual([[2, 0], 0]);
});

describe(`Enter`, () => {
    it(`sends, breaks the line with Shift alone, and does neither mid-composition or on a phone`, () => {
        const { host, press, sent } = keysOf();
        press(`Enter`);
        press(`Enter`, { shiftKey: true, metaKey: true });
        expect(press(`Enter`, { shiftKey: true })).toBe(false);
        press(`Enter`, { isComposing: true });
        host.mobile.value = true;
        press(`Enter`);
        expect(sent()).toEqual([2, 0]);
    });

    // The primary modifier: Ctrl in this suite, which runs on no Apple platform (⌘ on a Mac, where ⌃↩ just sends).
    it(`with the primary modifier opens a new agent where one is offered, never for a slash command`, () => {
        const { host, command, press, sent } = keysOf();
        host.send.freshAgent.start.mockReturnValue(true);
        press(`Enter`, { ctrlKey: true });
        expect(sent()).toEqual([0, 1]);
        press(`Enter`, { metaKey: true });
        expect(sent()).toEqual([1, 1]);
        command.value = { name: `review`, description: `` };
        press(`Enter`, { ctrlKey: true });
        expect(sent()).toEqual([2, 1]);
        command.value = undefined;
        host.send.freshAgent.start.mockReturnValue(false);
        press(`Enter`, { ctrlKey: true });
        expect(sent()).toEqual([3, 2]);
    });
});

describe(`Escape`, () => {
    it(`catches a live voice first, then abandons an armed edit`, () => {
        const { chat, host, live, press } = keysOf();
        chat.transcript.adopt([{ id: 1, role: `user`, text: `first`, rewindIndex: 0 }]);
        chat.transcript.beginEdit(chat.transcript.messages.value[0]!);
        live.value = true;
        expect(press(`Escape`)).toBe(true);
        expect([host.voice.quit.mock.calls.length, chat.transcript.editing.value?.id]).toEqual([1, 1]);
        live.value = false;
        expect(press(`Escape`)).toBe(true);
        expect(chat.transcript.editing.value).toBeUndefined();
    });

    it(`stops a generating turn, and leaves one parked on a card alone`, () => {
        const { chat, press } = keysOf();
        const stopTurn = jest.spyOn(chat.turn, `stop`).mockReturnValue(undefined);
        runningTurn(chat.turn);
        expect(press(`Escape`)).toBe(true);
        chat.transcript.adopt([{ id: 1, role: `assistant`, text: ``, permission: { requestId: `p1`, toolName: `Bash`, status: `pending` } }]);
        expect(press(`Escape`)).toBe(false);
        expect(stopTurn).toHaveBeenCalledTimes(1);
    });

    // A turn another window, a wake or the resume pass started, this window not attached to it yet, is stopped by its card.
    // A resume runs nothing a Stop could end (turn-doors.ts stopTurn answers `stopped: false`).
    it.each([
        [`running`, 1],
        [`stopping`, 0],
        [`resuming`, 0],
        [`idle`, 0],
    ] as const)(`and its hint act on a turn only the card says runs: %s`, (status, stops) => {
        const card: AgentStanding & { run: string } = { status, run: `r1`, attention: NO_ATTENTION };
        const { chat, keys, press, stopCard } = keysOf(() => card);
        const own = jest.spyOn(chat.turn, `stop`);
        expect(keys.composerHint.value === t(`chat.chatPane.escToStop`)).toBe(stops === 1);
        expect(press(`Escape`)).toBe(stops === 1);
        expect([stopCard.mock.calls.length, own.mock.calls.length]).toEqual([stops, 0]);
    });
});

describe(`words under a question`, () => {
    it.each([
        [`answer it`, true, `message`, `Enter answers · Esc for a message`],
        [`are a message past it`, false, `answer`, `Enter sends · Esc for an answer`],
    ])(`%s until Escape swaps them, and the hint says both keys`, (_what, typing, swapped, hint) => {
        const { host, press, keys, ...under } = keysOf();
        under.either.value = true;
        under.typing.value = typing;
        expect(keys.composerHint.value).toBe(hint);
        expect(press(`Escape`)).toBe(true);
        expect(host.dockAnswer.read.mock.calls).toEqual([[swapped]]);
    });
});

describe(`recall`, () => {
    it(`brings the last sent message back with ArrowUp on an empty box, and claims nothing over a selection`, () => {
        const { chat, host, press } = keysOf();
        host.history.value.record(`the one before`);
        expect(press(`ArrowUp`)).toBe(true);
        expect(host.popovers.recallInto.mock.calls).toEqual([[`the one before`]]);
        chat.draft.value = `half`;
        host.input.value!.value = `half`;
        host.input.value!.setSelectionRange(0, 4);
        expect(press(`ArrowUp`)).toBe(false);
        expect(host.popovers.recallInto).toHaveBeenCalledTimes(1);
    });

    it(`starts over when the pane moves to another chat`, async () => {
        const ring = freshRing();
        activeSandboxId.value = ring;
        const chat = shallowRef(new Conversation(`a`));
        const reset = jest.spyOn(inputHistoryFor(ring), `reset`);
        stop = inSetup(() => useRecallRing(() => chat.value)).stop;
        reset.mockClear();
        chat.value = new Conversation(`b`);
        await nextTick();
        expect(reset.mock.calls.length).toBeGreaterThan(0);
    });
});

it(`catches an armed voice send at the first keystroke of the reader's own`, () => {
    const { host, keys } = keysOf();
    keys.onInput();
    expect(host.voice.quit).toHaveBeenCalledTimes(1);
});

it(`teaches whichever key matters now, most urgent first`, () => {
    const { chat, host, command, spoken, keys } = keysOf();
    const hint = (): string => keys.composerHint.value ?? ``;
    expect(hint()).toBe(t(`chat.chatPane.atForFilesAndSettings`));
    chat.draft.value = `half`;
    expect(hint()).toBe(t(`chat.chatPane.shiftEnterNewLine`, { newline: t(`chat.chatPane.shiftEnterKeys`) }));
    host.history.value.record(`half`);
    chat.draft.value = ``;
    expect(hint()).toBe(t(`chat.chatPane.upForPreviousMessage`));
    host.send.continueKeyHint.value = `continue`;
    expect(hint()).toBe(`continue`);
    command.value = { name: `review`, description: `` };
    expect(hint()).toBe(t(`chat.chatPane.enterRunsCommand`, { name: `review` }));
    runningTurn(chat.turn);
    expect(hint()).toBe(t(`chat.chatPane.escToStop`));
    spoken.value = `spoken`;
    expect(hint()).toBe(`spoken`);
});
