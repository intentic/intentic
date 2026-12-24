import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { AgentCommand } from "@intentic/sandbox-contract/events/requests";
import { useT } from "@intentic/ui/i18n";
import { computed, createApp, h, nextTick, ref, shallowRef } from "vue";
import { activeSandboxId } from "../../../../../app/storage/activeSandbox";
import { inputHistoryFor } from "../../../drafts/inputHistory";
import { Conversation } from "../../../../../models/conversations/session/conversation";
import type { ChatMessage } from "../../../../../models/conversations/transcript/transcript";
import { conversationView } from "../../../../../models/conversations/panel/useChat-view";
import { type PopoverList, useComposerKeys, useRecallRing } from "../composerKeys";
import { runningTurn } from "../../../../../testing/runningTurn";
import { NO_ATTENTION } from "../../../../../models/agent-status/agentStatus-lanes";
import type { AgentStanding } from "../../../../../models/agent-status/agentStatus-standing";

// Pins who gets each key in the composer (an open list, then recall, then Escape's ladder, then Enter), what a
// keystroke of the user's own ends, and which key the one hint slot teaches at each moment.

const t = useT();
// A recall ring of its own per case: a ring keeps what it recorded for the page's lifetime.
let rings = 0;
const freshRing = (): string => `sb-keys-${(rings += 1)}`;

let unmount: (() => void) | undefined;
// `card` is the board's card for the chat, where a case has one; the board's Stop for it is caught.
const keysOf = (card?: () => AgentStanding | undefined) => {
    const chat = new Conversation(`c1`);
    const stopCard = jest.fn(() => Promise.resolve());
    const view = conversationView(
        computed(() => chat),
        card,
        stopCard,
    );
    const input = ref<HTMLTextAreaElement | null>(document.body.appendChild(document.createElement(`textarea`)));
    const open = ref<`mention` | `command` | undefined>();
    const command = ref<AgentCommand>();
    const popovers = {
        mentionOpen: computed(() => open.value === `mention`),
        commandOpen: computed(() => open.value === `command`),
        popoverDismissed: ref(false),
        recallInto: jest.fn(),
        caret: ref(0),
        syncCaret: jest.fn(),
        commandRun: computed(() => command.value),
    };
    const list = (): PopoverList => ({ move: jest.fn(), pickActive: jest.fn(() => true) });
    const lists = { mention: ref<PopoverList>(list()), command: ref<PopoverList>(list()) };
    const live = ref(false);
    const spoken = ref<string>();
    const voice = { live: computed(() => live.value), quit: jest.fn(), slotHint: computed(() => spoken.value) };
    const host = {
        view,
        input,
        history: shallowRef(inputHistoryFor(freshRing())),
        popovers,
        lists,
        voice,
        reachable: ref(true),
        mobile: ref(false),
        grow: jest.fn(),
        send: {
            continueKeyHint: ref<string | undefined>(undefined),
            submit: jest.fn(),
            freshAgent: { offered: ref(false), start: jest.fn(() => false) },
        },
    };
    let keys: ReturnType<typeof useComposerKeys> | undefined;
    const app = createApp({
        setup: () => {
            keys = useComposerKeys(host);
            return () => h(`div`);
        },
    });
    app.mount(document.createElement(`div`));
    unmount = () => app.unmount();
    // A key as the textarea hears it; returns whether the composer claimed it.
    const press = (key: string, init: KeyboardEventInit = {}): boolean => {
        const event = new KeyboardEvent(`keydown`, { key, cancelable: true, ...init });
        keys!.onKeydown(event);
        return event.defaultPrevented;
    };
    return { chat, host, open, command, live, spoken, press, stopCard, keys: keys! };
};

afterEach(() => {
    unmount?.();
    unmount = undefined;
    document.body.innerHTML = ``;
    resetSandboxScope();
});

describe(`an open list`, () => {
    it(`owns the arrows, Tab, Enter and Escape`, () => {
        const { host, open, press } = keysOf();
        open.value = `mention`;

        expect(press(`ArrowDown`)).toBe(true);
        expect(press(`ArrowUp`)).toBe(true);
        expect(host.lists.mention.value.move).toHaveBeenCalledTimes(2);
        expect(press(`Tab`)).toBe(true);
        expect(press(`Enter`)).toBe(true);
        expect(host.lists.mention.value.pickActive).toHaveBeenCalledTimes(2);
        expect(press(`Escape`)).toBe(true);
        expect(host.popovers.popoverDismissed.value).toBe(true);
        expect(host.send.submit).not.toHaveBeenCalled();
    });

    it(`lets Enter through to the composer when no row is active, and never takes Shift+Enter`, () => {
        const { host, open, press } = keysOf();
        open.value = `command`;
        host.lists.command.value = { move: jest.fn(), pickActive: jest.fn(() => false) };

        press(`Enter`);
        expect(host.send.submit).toHaveBeenCalledTimes(1);

        expect(press(`Enter`, { shiftKey: true })).toBe(false);
        expect(host.send.submit).toHaveBeenCalledTimes(1);
    });
});

describe(`Enter`, () => {
    it(`sends, with or without Cmd/Ctrl, and breaks the line with Shift`, () => {
        const { host, press } = keysOf();

        expect(press(`Enter`)).toBe(true);
        expect(press(`Enter`, { shiftKey: true, metaKey: true })).toBe(true);
        expect(press(`Enter`, { shiftKey: true })).toBe(false);

        expect(host.send.submit).toHaveBeenCalledTimes(2);
    });

    // The primary modifier: Ctrl in this suite, which runs on no Apple platform (⌘ on a Mac, where ⌃↩ just sends).
    it(`with the primary modifier opens a new agent where one is offered, and only then`, () => {
        const { host, press } = keysOf();
        host.send.freshAgent.start.mockReturnValue(true);

        expect(press(`Enter`, { ctrlKey: true })).toBe(true);
        expect(press(`Enter`, { metaKey: true })).toBe(true);
        press(`Enter`);
        expect(host.send.freshAgent.start).toHaveBeenCalledTimes(1);
        expect(host.send.submit).toHaveBeenCalledTimes(2);

        host.send.freshAgent.start.mockReturnValue(false);
        expect(press(`Enter`, { ctrlKey: true })).toBe(true);
        expect(host.send.submit).toHaveBeenCalledTimes(3);
    });

    it(`with Cmd/Ctrl runs a slash command here, never in a new agent`, () => {
        const { host, command, press } = keysOf();
        host.send.freshAgent.start.mockReturnValue(true);
        command.value = { name: `review`, description: `Review the diff.` };

        press(`Enter`, { ctrlKey: true });

        expect(host.send.freshAgent.start).not.toHaveBeenCalled();
        expect(host.send.submit).toHaveBeenCalledTimes(1);
    });

    it(`never sends mid-composition, or on a phone, where it is the newline`, () => {
        const { host, press } = keysOf();

        press(`Enter`, { isComposing: true });
        host.mobile.value = true;
        press(`Enter`);

        expect(host.send.submit).not.toHaveBeenCalled();
    });
});

describe(`Escape`, () => {
    it(`catches a live voice first, then abandons an armed edit`, () => {
        const { chat, host, live, press } = keysOf();
        const rows: ChatMessage[] = [{ id: 1, role: `user`, text: `first`, rewindIndex: 0 }];
        chat.transcript.adopt(rows);
        chat.transcript.beginEdit(chat.transcript.messages.value[0]!);
        live.value = true;

        expect(press(`Escape`)).toBe(true);
        expect(host.voice.quit).toHaveBeenCalledTimes(1);
        expect(chat.transcript.editing.value).toMatchObject({ id: 1 });

        live.value = false;
        expect(press(`Escape`)).toBe(true);
        expect(chat.transcript.editing.value).toBeUndefined();
    });

    it(`stops a generating turn, and leaves one parked on a card alone`, () => {
        const { chat, press } = keysOf();
        const stop = jest.spyOn(chat.turn, `stop`).mockReturnValue(undefined);
        runningTurn(chat.turn);

        expect(press(`Escape`)).toBe(true);
        expect(stop).toHaveBeenCalledTimes(1);

        chat.transcript.adopt([{ id: 1, role: `assistant`, text: ``, permission: { requestId: `p1`, toolName: `Bash`, status: `pending` } }]);
        expect(press(`Escape`)).toBe(false);
        expect(stop).toHaveBeenCalledTimes(1);
    });

    // A turn another window, a wake or the resume pass started, this window not attached to it yet: Escape stops it the
    // board's way (ConversationView.stop), and lets go once a Stop made anywhere is unwinding it.
    it(`stops a turn only the card says runs, by the card, and nothing once it is ending`, () => {
        const card = shallowRef<AgentStanding & { run?: string }>({ status: `running`, run: `r1`, attention: NO_ATTENTION });
        const { chat, press, stopCard } = keysOf(() => card.value);
        const own = jest.spyOn(chat.turn, `stop`);

        expect(press(`Escape`)).toBe(true);
        expect(stopCard).toHaveBeenCalledTimes(1);
        expect(own).not.toHaveBeenCalled();

        card.value = { status: `stopping`, attention: NO_ATTENTION };
        expect(press(`Escape`)).toBe(false);
        card.value = { status: `idle`, attention: NO_ATTENTION };
        expect(press(`Escape`)).toBe(false);
        expect(stopCard).toHaveBeenCalledTimes(1);
    });

    // A resume runs nothing a Stop could end (turn-doors.ts stopTurn answers `stopped: false`): Escape leaves it alone.
    it(`leaves a resume alone, which runs nothing to stop`, () => {
        const card = shallowRef<AgentStanding>({ status: `resuming`, attention: NO_ATTENTION });
        const { keys, press, stopCard } = keysOf(() => card.value);

        expect(press(`Escape`)).toBe(false);
        expect(stopCard).not.toHaveBeenCalled();
        expect(keys.composerHint.value).not.toBe(t(`chat.chatPane.escToStop`));
    });
});

describe(`recall`, () => {
    it(`brings the last sent message back with ArrowUp on an empty box`, () => {
        const { host, press } = keysOf();
        host.history.value.record(`the one before`);

        expect(press(`ArrowUp`)).toBe(true);

        expect(host.popovers.recallInto.mock.calls).toEqual([[`the one before`]]);
    });

    it(`claims nothing while text is selected`, () => {
        const { chat, host, press } = keysOf();
        host.history.value.record(`the one before`);
        chat.draft.value = `half`;
        host.input.value!.value = `half`;
        host.input.value!.setSelectionRange(0, 4);

        expect(press(`ArrowUp`)).toBe(false);
        expect(host.popovers.recallInto).not.toHaveBeenCalled();
    });

    it(`resets both rings when the pane moves to another chat`, async () => {
        const ring = freshRing();
        activeSandboxId.value = ring;
        const chat = shallowRef(new Conversation(`a`));
        const history = inputHistoryFor(ring);
        const reset = jest.spyOn(history, `reset`);
        const app = createApp({
            setup: () => {
                useRecallRing(() => chat.value);
                return () => h(`div`);
            },
        });
        app.mount(document.createElement(`div`));
        unmount = () => app.unmount();

        chat.value = new Conversation(`b`);
        await nextTick();

        expect(reset).toHaveBeenCalledTimes(2);
    });
});

describe(`typing`, () => {
    it(`grows the box, follows the caret, and catches an armed voice send`, () => {
        const { host, keys } = keysOf();

        keys.onInput();

        expect(host.grow).toHaveBeenCalledTimes(1);
        expect(host.popovers.syncCaret).toHaveBeenCalledTimes(1);
        expect(host.voice.quit).toHaveBeenCalledTimes(1);
    });
});

describe(`the hint slot`, () => {
    it(`teaches whichever key matters now, most urgent first`, () => {
        const { chat, host, command, spoken, keys } = keysOf();
        expect(keys.composerHint.value).toBe(t(`chat.chatPane.atForFilesAndSettings`));

        chat.draft.value = `half`;
        expect(keys.composerHint.value).toBe(t(`chat.chatPane.shiftEnterNewLine`, { newline: t(`chat.chatPane.shiftEnterKeys`) }));
        host.send.freshAgent.offered.value = true;
        expect(keys.composerHint.value).toContain(`Enter for a new agent`);
        host.send.freshAgent.offered.value = false;

        chat.draft.value = ``;
        host.history.value.record(`the one before`);
        expect(keys.composerHint.value).toBe(t(`chat.chatPane.upForPreviousMessage`));

        host.send.continueKeyHint.value = t(`chat.chatPane.enterToContinue`);
        expect(keys.composerHint.value).toBe(t(`chat.chatPane.enterToContinue`));

        command.value = { name: `review`, description: `Review the diff.` };
        expect(keys.composerHint.value).toBe(t(`chat.chatPane.enterRunsCommand`, { name: `review` }));

        runningTurn(chat.turn);
        expect(keys.composerHint.value).toBe(t(`chat.chatPane.escToStop`));

        spoken.value = `Sending in a moment, Esc to catch it`;
        expect(keys.composerHint.value).toBe(`Sending in a moment, Esc to catch it`);
    });

    it(`teaches Escape for a turn only the card says runs`, () => {
        const card = shallowRef<AgentStanding & { run?: string }>({ status: `idle`, attention: NO_ATTENTION });
        const { keys } = keysOf(() => card.value);
        expect(keys.composerHint.value).toBe(t(`chat.chatPane.atForFilesAndSettings`));

        card.value = { status: `running`, run: `r1`, attention: NO_ATTENTION };
        expect(keys.composerHint.value).toBe(t(`chat.chatPane.escToStop`));
    });
});
