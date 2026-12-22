import type { Disposable } from "@intentic/extension-api";
import { flashElement } from "@intentic/ui/motion";
import { computed, customRef, nextTick, onBeforeUnmount, onMounted, type Ref, ref, shallowRef, watch } from "vue";
import { type FoundWords, foundWords } from "../../../models/messages/rich/foundWords";
import { registerBuiltin } from "../../../workbench/commands/builtinCommands";
import { publishContextKey } from "../../../workbench/commands/contextKeys";

// FINDING WORDS IN A CONVERSATION. The whole of it is on the page, every thread with the contact and every day, so the
// search is of what is drawn (foundWords.ts) and answers as the reader types, asking the daemon nothing. It starts from
// the newest match, as a chat is read, and Enter goes back through the older ones; the matches stay lit and counted while
// the bar is open, through messages that arrive and code that takes its colours meanwhile.

const ALL = `message-find`;
const CURRENT = `message-find-current`;
// Where a message's words are: what it says, and the names of its files.
const WORDS = `[data-message-body], [data-file-name], [data-topic]`;

// Painted by the browser over the text as it stands (styles.css `::highlight`), so no element is wrapped and nothing moves.
const lit = (): HighlightRegistry | undefined => (typeof Highlight === `undefined` ? undefined : CSS.highlights);
const paint = (found: readonly FoundWords[], current: FoundWords | undefined): void => {
    const registry = lit();
    if (registry === undefined) {
        return;
    }
    const all = new Highlight();
    for (const match of found) {
        all.add(new StaticRange(match));
    }
    registry.set(ALL, all);
    const one = new Highlight(...(current === undefined ? [] : [new StaticRange(current)]));
    one.priority = 1;
    registry.set(CURRENT, one);
};
const unpaint = (): void => {
    lit()?.delete(ALL);
    lit()?.delete(CURRENT);
};

// Brings a match to the middle of the pane at once, through a wide table or code block that scrolls by itself.
const bring = (pane: HTMLElement, match: FoundWords): void => {
    (match.startContainer.parentElement ?? match.root).scrollIntoView({ block: `nearest`, inline: `nearest` });
    const range = match.root.ownerDocument.createRange();
    range.setStart(match.startContainer, match.startOffset);
    range.setEnd(match.endContainer, match.endOffset);
    // A test DOM lays nothing out.
    const at = range.getBoundingClientRect?.();
    if (at !== undefined) {
        const top = pane.getBoundingClientRect().top;
        pane.scrollTo({ top: pane.scrollTop + at.top - top - pane.clientHeight / 2 });
    }
};

// Mod+F while the conversation is on screen (builtinCommands.ts); anywhere else it stays the browser's.
const useFindCommand = (scroller: ConversationFindHost[`scroller`], open: () => Promise<void>): void => {
    const onScreen = customRef<boolean>(() => ({
        get: () => scroller.value !== null && scroller.value.closest(`[inert]`) === null,
        set: () => undefined,
    }));
    let claims: readonly Disposable[] = [];
    onMounted(() => {
        claims = [publishContextKey(`conversationOnScreen`, onScreen), registerBuiltin(`messages.find`, () => void open())];
    });
    onBeforeUnmount(() => {
        for (const claim of claims) {
            claim.dispose();
        }
    });
};

export interface ConversationFindHost {
    readonly scroller: Readonly<Ref<HTMLElement | null>>;
    /** The reader is taken somewhere: the timeline stops finding its own place. */
    readonly settle: () => void;
    /** Where the keyboard goes once the search is over. */
    readonly done: () => void;
}

export const useConversationFind = ({ scroller, settle, done }: ConversationFindHost) => {
    const finding = ref(false);
    const query = ref(``);
    const field = ref<{ focus: (select?: boolean) => void } | null>(null);
    const found = shallowRef<readonly FoundWords[]>([]);
    /** The match the reader is on, counted back from the newest. */
    const at = ref(0);
    const currentOf = (matches: readonly FoundWords[]): FoundWords | undefined => matches[matches.length - 1 - at.value];

    const show = (): void => {
        const current = currentOf(found.value);
        paint(found.value, current);
        const pane = scroller.value;
        if (current === undefined || pane === null) {
            return;
        }
        settle();
        bring(pane, current);
        if (lit() === undefined) {
            flashElement(current.root);
        }
    };
    const read = (): readonly FoundWords[] => (scroller.value === null ? [] : foundWords(scroller.value.querySelectorAll(WORDS), query.value));

    // The page moved under the search (a message came, code was coloured): the same match stays the current one.
    const reread = (): void => {
        const current = currentOf(found.value);
        const place = current === undefined ? 0 : found.value.filter((match) => match.root === current.root).indexOf(current);
        found.value = read();
        const same = found.value.filter((match) => match.root === current?.root)[place];
        at.value = same === undefined ? Math.min(at.value, Math.max(0, found.value.length - 1)) : found.value.length - 1 - found.value.indexOf(same);
        paint(found.value, currentOf(found.value));
    };
    let frame: number | undefined;
    const observer = new MutationObserver(() => {
        frame ??= requestAnimationFrame(() => {
            frame = undefined;
            reread();
        });
    });

    const step = (by: 1 | -1): void => {
        if (found.value.length > 0) {
            at.value = (at.value + by + found.value.length) % found.value.length;
            show();
        }
    };
    const open = async (): Promise<void> => {
        finding.value = true;
        await nextTick();
        field.value?.focus(true);
    };
    const stop = (): void => {
        cancelAnimationFrame(frame ?? 0);
        frame = undefined;
        observer.disconnect();
        found.value = [];
        unpaint();
    };
    const close = (): void => {
        finding.value = false;
        done();
    };

    watch([query, finding], () => {
        stop();
        if (finding.value && scroller.value !== null) {
            at.value = 0;
            found.value = read();
            show();
            observer.observe(scroller.value, { childList: true, subtree: true, characterData: true });
        }
    });

    useFindCommand(scroller, open);
    onBeforeUnmount(stop);

    return {
        finding,
        query,
        field,
        /** Where the reader is among the matches, from 1 at the newest; none before anything is typed. */
        place: computed(() => (query.value.trim() === `` ? undefined : { index: found.value.length === 0 ? 0 : at.value + 1, count: found.value.length })),
        older: () => step(1),
        newer: () => step(-1),
        open,
        close,
    };
};
