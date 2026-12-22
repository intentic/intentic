import { useDevice } from "@intentic/ui";
import { onScopeDispose, type Ref, watch } from "vue";
import { whenIdle } from "../../../lib/whenIdle";

// Lays the content-visibility:auto rows (chat.css) out for real while the page is idle, since scrollHeight is otherwise
// built from estimates. A row marked `data-realize` is drawn for one frame, which records its remembered size, and goes
// back to skipping as the next few take their turn: each frame is a paint of the page, so none is spent on that alone.
//
// A FEW ROWS AT A TIME, AND EACH ROW ONCE. All of them together, on opening and again as every turn ended, was one task
// of 60 to 100ms for the 214 rows of an ordinary long chat (2026-12-22), landing just as the reader starts their reply.

// Rows laid out per idle moment: about a frame's work for a laptop.
const BATCH = 48;
const REALIZE = `data-realize`;

const onResize = (element: HTMLElement | null, heard: () => void): (() => void) => {
    if (element === null || typeof ResizeObserver === `undefined`) {
        return () => {};
    }
    const observer = new ResizeObserver(heard);
    observer.observe(element);
    return () => observer.disconnect();
};

export const useTranscriptWarmup = (transcript: {
    readonly scroller: Readonly<Ref<HTMLElement | null>>;
    readonly content: Readonly<Ref<HTMLElement | null>>;
    /** A new transcript on screen, a tab switch, a history open. */
    readonly conversationId: Readonly<Ref<string>>;
    /** Rows in the list, watched for the bulk arrivals rather than for a streamed frame. */
    readonly messageCount: Readonly<Ref<number>>;
    readonly streaming: Readonly<Ref<boolean>>;
}): void => {
    // Rows whose size is known, at the width it was taken at.
    let known = new WeakSet<Element>();
    let width: number | undefined;
    // The rows laid out for real in the frame on screen.
    let marked: readonly Element[] = [];
    let queued = false;
    let disposed = false;
    // Not on a phone. It is work a phone pays in long frames at a chat's opening, and what it buys is an exact scrollbar,
    // and a phone's scrollbar is an overlay that shows only while the finger moves. Rows there take their real height as
    // they come into view, and scroll anchoring holds the reader's place when one above them does.
    const { mobile, coarse } = useDevice();

    const drawn = (): readonly Element[] => [...(transcript.scroller.value?.getElementsByClassName(`chat-message`) ?? [])];
    // The newest rows nobody has laid out yet, the reader being nearest to those.
    const owed = (): readonly Element[] => {
        const rows: Element[] = [];
        for (const row of drawn().toReversed()) {
            if (!known.has(row)) {
                rows.push(row);
            }
            if (rows.length === BATCH) {
                break;
            }
        }
        return rows;
    };

    const pass = (): void => {
        const box = transcript.scroller.value;
        // Another width wraps every row again.
        if (box !== null && box.clientWidth !== width) {
            known = new WeakSet();
            width = box.clientWidth;
        }
        for (const row of marked) {
            row.removeAttribute(REALIZE);
        }
        marked = disposed ? [] : owed();
        // Undefined once the document has torn down between scheduling this and running it.
        const view = globalThis.window as (Window & typeof globalThis) | undefined;
        if (marked.length === 0 || view === undefined) {
            queued = false;
            return;
        }
        for (const row of marked) {
            known.add(row);
            row.setAttribute(REALIZE, ``);
        }
        // The first callback comes before the frame that draws them, the second after it.
        view.requestAnimationFrame(() => view.requestAnimationFrame(() => whenIdle(pass)));
    };
    const warm = (): void => {
        if (queued || disposed || mobile.value || coarse.value) {
            return;
        }
        queued = true;
        whenIdle(pass);
    };

    // Warms up on:
    // - a new transcript (tab switch, history open)
    // - a bulk arrival of messages while idle
    // - a streamed turn ending, whose own rows grew since they were last laid out
    // - more rows drawn above (paneWindow.ts), which nothing else here hears of; not while a turn writes, which resizes
    //   the content with every word
    watch(transcript.conversationId, warm, { immediate: true });
    watch(transcript.messageCount, (now, before) => {
        if (!transcript.streaming.value && Math.abs(now - before) > 1) {
            warm();
        }
    });
    watch(transcript.streaming, (now, was) => {
        if (was && !now) {
            for (const row of drawn().slice(-BATCH)) {
                known.delete(row);
            }
            warm();
        }
    });
    watch(transcript.content, (content, _previous, onCleanup) => onCleanup(onResize(content, () => !transcript.streaming.value && warm())), {
        immediate: true,
        flush: `post`,
    });
    onScopeDispose(() => {
        disposed = true;
    });
};
