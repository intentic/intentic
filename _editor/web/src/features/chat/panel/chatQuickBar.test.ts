// The floating scratch pad: it draws exactly while the chat is tucked away and no composer is already on screen, it is
// open exactly while the reader is in it, and what it opens into is the chat's own composer rather than a second one.
import { mountInChat, mountPanel, settle, useMountedPanel } from "../../../testing/mountedChatPanel";
import { useChat } from "../../../models/conversations/run/useChat";
import { focusComposer } from "../../../models/conversations/tabs/useChat-tabs";
import { chatTucked, setChatTucked, showChat } from "../../../models/conversations/panel/chatPanelLayout";
import { draftConversation, reveal } from "../../../models/conversations/panel/useChat-reveal";
import { chatBarSlot, chatFullSlot } from "../../../workbench/window/panelSlots";
import ChatQuickBar from "./ChatQuickBar.vue";

useMountedPanel();
beforeEach(() => {
    chatFullSlot.value = null;
    setChatTucked(true);
});
afterEach(() => setChatTucked(false));

const bar = (): HTMLElement | null => document.querySelector(`.chat-quick-float`);
const pill = (): HTMLButtonElement => document.querySelector<HTMLButtonElement>(`.chat-quick-pill`)!;
const opened = (): boolean => bar()?.classList.contains(`chat-quick-open`) === true;
// The page the bar floats over, and one control on it.
const mountBar = async (): Promise<HTMLElement> => {
    const elsewhere = document.createElement(`button`);
    document.body.append(elsewhere);
    await mountInChat(ChatQuickBar);
    return elsewhere;
};
const open = async (): Promise<void> => {
    pill().click();
    await settle();
    expect(opened()).toBe(true);
};
const pressOn = async (target: Element): Promise<void> => {
    target.dispatchEvent(new Event(`pointerdown`, { bubbles: true }));
    await settle();
};
const caretLandsOn = async (target: Element): Promise<void> => {
    target.dispatchEvent(new FocusEvent(`focusin`, { bubbles: true }));
    await settle();
};

it(`draws, and publishes its slot, only while no composer is on screen`, async () => {
    await mountBar();
    expect(chatBarSlot.value?.isConnected).toBe(true);

    // Home's page publishes its slot: the whole panel is on that screen, composer included.
    chatFullSlot.value = document.createElement(`div`);
    await settle();
    expect(bar()).toBeNull();

    chatFullSlot.value = null;
    await settle();
    await open();
    showChat();
    await settle();
    expect([chatTucked.value, bar(), chatBarSlot.value]).toEqual([false, null, null]);
});

// The faded form is held out of reach by `inert` in the render: a transitioned `visibility` kept the composer
// unfocusable for the whole fade, so the caret arriving with a summons landed nowhere.
it(`opens for a caret summoned anywhere, within its reach in the same frame`, async () => {
    await mountBar();
    focusComposer();
    await settle();

    expect(opened()).toBe(true);
    expect([pill(), document.querySelector(`.chat-quick-host`)!].map((form) => form.hasAttribute(`inert`))).toEqual([true, false]);
});

// The card holding the turn is drawn in the transcript, and the pad has none: a composer here would read as the way to
// answer, and the answer is not a message.
it(`turns into a door to the chat while a card waits for an answer`, async () => {
    useChat().active.value.transcript.restoreMessages([
        { role: `assistant`, text: ``, permission: { requestId: `perm1`, toolName: `Bash`, status: `pending` } },
    ]);
    await mountBar();
    focusComposer();
    await settle();
    expect(opened()).toBe(false);

    pill().click();
    await settle();
    expect([opened(), chatTucked.value]).toEqual([false, false]);
});

// The model list, the mode menu and their kind hang off the composer but are teleported to the body.
it(`closes when a press or the caret lands anywhere else, never inside it or its menus, and keeps the draft`, async () => {
    const elsewhere = await mountBar();
    await open();
    useChat().active.value.draft.value = `half a thought`;
    const menu = document.createElement(`div`);
    menu.className = `ui-anchored`;
    document.body.append(menu);
    for (const inside of [document.querySelector(`.chat-quick-host`)!, menu]) {
        await pressOn(inside);
        await caretLandsOn(inside);
        expect(opened()).toBe(true);
    }

    await pressOn(elsewhere);
    expect([opened(), useChat().active.value.draft.value]).toEqual([false, `half a thought`]);
    await open();
    await caretLandsOn(elsewhere);
    expect(opened()).toBe(false);
});

// Escape means four things in the composer (stop the turn, abandon an edit, quit hands-free, dismiss a list), and
// closing the pad is last in that queue.
it(`closes on Escape unless the composer claimed that press`, async () => {
    await mountBar();
    await open();
    const escape = async (claimed: boolean): Promise<void> => {
        const event = new KeyboardEvent(`keydown`, { key: `Escape`, bubbles: true, cancelable: true });
        if (claimed) {
            event.preventDefault();
        }
        bar()?.dispatchEvent(event);
        await settle();
    };
    await escape(true);
    expect(opened()).toBe(true);
    await escape(false);
    expect([opened(), document.activeElement]).toEqual([false, pill()]);
});

it(`opens into the panel's own composer alone: no transcript, one chat of a split`, async () => {
    useChat().active.value.transcript.restoreMessages([{ role: `user`, text: `an earlier turn` }]);
    const beside = draftConversation();
    reveal({ verb: `beside`, entries: [beside], focus: beside.conversationId, caret: false });
    await mountPanel({ bar: true });

    expect([`.chat-footer`, `.chat-pane`, `.chat-turns`].map((part) => document.querySelectorAll(part).length)).toEqual([1, 1, 0]);
});
