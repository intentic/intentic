import { opensOnWord, wordsApart } from "@intentic/sandbox-contract/schemas/agent-search";
import { onScopeDispose, type Ref, watch } from "vue";
import { lookedFor, type LookedFor } from "../../../models/conversations/panel/lookedFor";
import { type FoundWords, foundWords } from "../../../models/messages/rich/foundWords";
import { bringTo, light, unlight } from "../../../models/messages/rich/litWords";

// A CHAT OPENED FROM A SEARCH OPENS AT WHAT WAS FOUND (lookedFor.ts): the words are lit wherever they stand in it, and the
// message the board quoted is brought to the middle of the pane.
//
// Its rows are not all there at once: the transcript arrives, and then its older rows a slice at a time while the page is
// idle (paneWindow.ts), so the pane is read again as it grows. The quoted message is gone to the moment it is drawn. One that
// is still not there once the rows have stopped coming (older than the rows a chat draws, or quoted from words the page
// draws differently) gives way to the newest message that has the words, and none at all leaves the chat at its end.
// The reader scrolling or typing first is the reader having taken over, and nothing moves them.

// The words of one message as drawn (ChatMessageView).
const WORDS = `[data-message-text]`;
// How long the rows have to stand still before the quoted message is given up on: longer than one idle slice takes.
const SETTLED_MS = 900;
// How often the words are looked for again in a transcript that keeps changing under them (a streaming turn).
const REREAD_MS = 250;
// How much of the quote names its message: enough to be the only place it is said, short enough to lie within one line.
const NAMES = 32;

const flat = (text: string): string => text.replace(/\s+/gu, ` `).toLowerCase();

/** The match the board quoted, among those drawn: the one in a message that says the quote around the words. */
export const quotedMatch = (found: readonly FoundWords[], quote: string, words: string): FoundWords | undefined => {
    const said = flat(quote).replaceAll(`…`, ``).trim();
    const at = Math.max(0, said.indexOf(flat(words).trim()));
    // From the words on, or up to them where they end the quote.
    const after = said.slice(at, at + NAMES).trim();
    const before = said.slice(Math.max(0, at + words.trim().length - NAMES), at + words.trim().length).trim();
    const name = after.length >= before.length ? after : before;
    return found.find((match) => flat(match.root.textContent ?? ``).includes(name));
};

const LETTER = /[\p{L}\p{N}\p{M}]/u;

// Whether a match on the page is one the board's search would have made (agent-search.ts): its case where that counts, and
// the edge of a word where the query asks for one.
const answers = (match: FoundWords, words: string, matchCase: boolean): boolean => {
    const { startContainer, startOffset, endContainer, endOffset } = match;
    if (matchCase && startContainer === endContainer && (startContainer.textContent ?? ``).slice(startOffset, endOffset) !== words.trim()) {
        return false;
    }
    const before = (startContainer.textContent ?? ``).charAt(startOffset - 1);
    const after = (endContainer.textContent ?? ``).charAt(endOffset);
    return !(opensOnWord(words) && LETTER.test(before)) && !(/\s$/u.test(words) && LETTER.test(after));
};

const inPageOrder = (a: FoundWords, b: FoundWords): number =>
    a.startContainer === b.startContainer
        ? a.startOffset - b.startOffset
        : a.startContainer.compareDocumentPosition(b.startContainer) & Node.DOCUMENT_POSITION_PRECEDING
          ? 1
          : -1;

/** Where a query's words stand on the page: together as typed, else each of them, as the board found them. */
export const wordsOnPage = (roots: Iterable<Element>, { words, matchCase }: Pick<LookedFor, "words" | "matchCase">): readonly FoundWords[] => {
    const messages = [...roots];
    const matching = (term: string): FoundWords[] => foundWords(messages, term).filter((match) => answers(match, term, matchCase));
    const together = matching(words);
    return together.length > 0
        ? together
        : wordsApart(words)
              .flatMap((word) => matching(` ${word}`))
              .sort(inPageOrder);
};

export interface FoundInChatHost {
    readonly scroller: Readonly<Ref<HTMLElement | null>>;
    readonly content: Readonly<Ref<HTMLElement | null>>;
    readonly conversationId: () => string;
    // The reader is taken away from the newest message: new rows no longer pull the pane down to it.
    readonly leave: () => void;
}

export const useFoundInChat = (host: FoundInChatHost): void => {
    let stop = (): void => {};

    const start = (asked: LookedFor, content: HTMLElement): void => {
        // Whether the pane still owes the reader a jump; a title's hit never does.
        let owed = asked.quote !== undefined;
        let current: FoundWords | undefined;
        let settle: ReturnType<typeof setTimeout> | undefined;
        let reread: ReturnType<typeof setTimeout> | undefined;

        const go = (match: FoundWords | undefined): void => {
            owed = false;
            const pane = host.scroller.value;
            if (match !== undefined && pane !== null) {
                current = match;
                host.leave();
                bringTo(pane, match);
            }
        };
        const read = (last: boolean): void => {
            const found = wordsOnPage(content.querySelectorAll(WORDS), asked);
            if (owed) {
                const quoted = asked.quote === undefined ? undefined : quotedMatch(found, asked.quote, asked.words);
                if (quoted !== undefined || last) {
                    go(quoted ?? found.at(-1));
                }
            } else if (current !== undefined) {
                // The page moved under it (code took its colours, a row re-rendered): the same message's match stays the lit one.
                current = found.find((match) => match.root === current?.root) ?? current;
            }
            light(found, current);
        };
        const wait = (): void => {
            clearTimeout(settle);
            if (owed) {
                settle = setTimeout(() => read(true), SETTLED_MS);
            }
        };
        const observer = new MutationObserver(() => {
            wait();
            reread ??= setTimeout(() => {
                reread = undefined;
                read(false);
            }, owed ? 0 : REREAD_MS);
        });
        const taken = new AbortController();
        for (const sign of [`wheel`, `touchstart`, `keydown`, `pointerdown`] as const) {
            host.scroller.value?.addEventListener(sign, () => (owed = false), { passive: true, signal: taken.signal });
        }
        observer.observe(content, { childList: true, subtree: true, characterData: true });
        read(false);
        wait();

        stop = () => {
            clearTimeout(settle);
            clearTimeout(reread);
            observer.disconnect();
            taken.abort();
            unlight();
            stop = () => {};
        };
    };

    // After the render, so the transcript of a chat just opened is the one that is read, and its pane has gone to its newest
    // message (paneScroll.ts) before it is taken from there.
    watch(
        [lookedFor, host.conversationId, host.content] as const,
        ([asked, id, content]) => {
            stop();
            if (asked !== undefined && asked.conversationId === id && content !== null) {
                start(asked, content);
            }
        },
        { immediate: true, flush: `post` },
    );
    onScopeDispose(() => {
        stop();
        if (lookedFor.value?.conversationId === host.conversationId()) {
            lookedFor.value = undefined;
        }
    });
};
