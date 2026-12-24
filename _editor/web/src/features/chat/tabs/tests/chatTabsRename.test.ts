import { t } from "@intentic/ui/i18n";
import type { ComponentPublicInstance } from "vue";
import { useChat } from "../../../../models/conversations/run/useChat";
import { setAgents } from "../../../../models/fleet/useAgents-registry";
import { agent, chatList, open, openDrafts, settle } from "../../../../testing/mountedChatList";

// What one row holds that the others must not feel: its rename, and the words waiting in its composer.
const mountList = chatList();

// Regression: a row that left mid-rename left nothing to blur the edit shut, so reopening that chat from the board drew
// an empty "New agent" field in the lane instead of its card.
it(`keeps a rename open while its row is on screen, and ends it with the row`, async () => {
    const seed = (revision: number): void => setAgents([agent(`working`), agent(`other`)], revision);
    seed(100);
    const { el, list, row } = await mountList();
    open(`working`);
    open(`other`);
    await settle();
    const field = (): Element | null => el.querySelector(`input[aria-label="Chat title"]`);
    list.value!.beginRename(`working`);
    await settle();
    seed(101);
    await settle();
    expect([field(), row(`working`)]).toEqual([expect.any(HTMLInputElement), null]);

    useChat().closeTabs(new Set([`working`]));
    await settle();
    open(`working`);
    await settle();
    expect([field(), row(`working`)]).toEqual([null, expect.any(HTMLElement)]);
});

// perf-browser's chat-typing budget counts every render a key causes: the unsent mark's words, once read in the slot of
// the card that carries the mark, redrew the whole card on each key.
it(`redraws the unsent mark on a keystroke, and not the card or row that carry it`, async () => {
    const [id] = openDrafts(2);
    useChat().setActive(id!);
    // Titled, or the row is named by the words themselves and has to follow them.
    useChat().active.value.title.value = `Provider usage limits`;
    const updated: (string | undefined)[] = [];
    const { row } = await mountList((app) =>
        app.mixin({
            updated(this: ComponentPublicInstance) {
                updated.push((this.$options as { readonly __name?: string }).__name);
            },
        }),
    );
    updated.length = 0;
    for (const key of ` more`) {
        useChat().active.value.draft.value += key;
        await settle();
    }
    expect(updated.filter((name) => name === `RailCard` || name === `ChatTabRow`)).toEqual([]);
    expect(row(id!)!.querySelector(`[aria-label^="${t(`common.unsentMark.draft`)}"]`)?.getAttribute(`aria-label`)).toContain(`words 0 more`);
});
