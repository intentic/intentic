import { afterPaint } from "../../lib/afterPaint";

// WHEN WHAT THIS PAGE DREW IS ON SCREEN. A frame's callback runs before that frame is drawn, and the drawing is another
// process's: the first menu of a session takes it a tenth of a second. A web page cut out before then shows a hole. Chromium
// says when an element's text reached the screen (Element Timing), once for each element that asked to be told. It says
// nothing of text drawn at no opacity, so what comes over a page may not fade in (leaving.ts `isRushed`).

const ASKED = `elementtiming`;
// Past this the surface is shown whatever became of it; a person waits for it all this while.
const LONGEST_MS = 400;
// A surface asks for its first few words; the rest of it comes in the same frame.
const FEW = 40;

const hasWords = (element: Element): boolean => [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? ``).trim() !== ``);

const waiting = new Set<{ readonly surface: Element; readonly done: () => void }>();
// What is on screen by now, or was waited for in vain. Asked about is not enough: a second change in the same moment asks
// again, and is not to take the first one's question for an answer.
const told = new WeakSet<Element>();
let observer: PerformanceObserver | undefined;
const heard = (entries: PerformanceObserverEntryList): void => {
    // SAFETY: only `element` entries are asked for, and theirs is the element, or null once it is gone.
    const elements = entries.getEntries().flatMap((entry) => (entry as PerformanceEntry & { readonly element?: Element | null }).element ?? []);
    for (const wait of waiting) {
        if (elements.some((element) => wait.surface.contains(element))) {
            wait.done();
        }
    }
};

const tells = (): boolean => typeof PerformanceObserver !== `undefined` && PerformanceObserver.supportedEntryTypes.includes(`element`);

/** Resolves once all that this page has drawn by now is on screen, a picture without a word in it too. `stage` has the word
 *  that is waited for, under what fills it. */
export const allPresented = async (stage: Element): Promise<void> => {
    const word = Object.assign(document.createElement(`span`), { textContent: `·`, ariaHidden: `true`, className: `pointer-events-none absolute top-1/2 left-1/2` });
    stage.prepend(word);
    await presented(word);
    word.remove();
};

/** Resolves once what is new in `surface` is on screen. Called before the frame that draws it, or it is not told. */
export const presented = (surface: Element): Promise<void> => {
    const fresh = tells() ? [surface, ...surface.querySelectorAll(`*`)].filter((element) => !told.has(element) && hasWords(element)) : [];
    if (fresh.length === 0) {
        // The frame after the next one's callback has the next one behind it.
        return afterPaint().then(afterPaint);
    }
    if (observer === undefined) {
        observer = new PerformanceObserver(heard);
        observer.observe({ type: `element` });
    }
    for (const element of fresh.slice(0, FEW)) {
        element.setAttribute(ASKED, `surface`);
    }
    return new Promise((resolve) => {
        const wait = {
            surface,
            done: (): void => {
                clearTimeout(cap);
                waiting.delete(wait);
                fresh.forEach((element) => told.add(element));
                resolve();
            },
        };
        const cap = setTimeout(wait.done, LONGEST_MS);
        waiting.add(wait);
    });
};
