import type { LocalBrowserAct, LocalBrowserFind } from "@intentic/web/local-host";

/* FIND IN PAGE, STOOD IN FOR ON A DEV SERVER (src-tauri/src/browser/find.rs): the words marked in a frame as Chromium marks
   them, and which of them is shown. A document read is looked through by the editor, which says what it found. */

type Finds = Extract<LocalBrowserAct, { do: `find` | `findStep` | `findEnd` | `found` }>;

const [ALL, CURRENT] = [`find`, `find-current`];

const rangesIn = (page: Document, words: string): readonly Range[] => {
    const wanted = words.toLowerCase();
    if (wanted === ``) {
        return [];
    }
    const walker = page.createTreeWalker(page.body, NodeFilter.SHOW_TEXT);
    const ranges: Range[] = [];
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const text = (node.textContent ?? ``).toLowerCase();
        for (let at = text.indexOf(wanted); at !== -1; at = text.indexOf(wanted, at + wanted.length)) {
            const range = page.createRange();
            range.setStart(node, at);
            range.setEnd(node, at + wanted.length);
            ranges.push(range);
        }
    }
    return ranges;
};

/** Marks them in the page `view` shows, and has the one it is at in sight. */
const mark = (view: Window & typeof globalThis, ranges: readonly Range[], at: number): void => {
    if (view.document.getElementById(ALL) === null) {
        const style = view.document.createElement(`style`);
        style.id = ALL;
        style.textContent = `::highlight(${ALL}){background:#ff0}::highlight(${CURRENT}){background:#ff9632}`;
        view.document.head.append(style);
    }
    const current = ranges[at - 1];
    view.CSS.highlights.set(ALL, new view.Highlight(...ranges));
    view.CSS.highlights.set(CURRENT, new view.Highlight(...(current === undefined ? [] : [current])));
    current?.startContainer.parentElement?.scrollIntoView({ block: `center` });
};

/** What is looked for in a tab once `asked` is done, whose page is in `frame`; none there where the editor draws it. */
export const looked = (was: LocalBrowserFind | undefined, asked: Finds, frame: HTMLIFrameElement | undefined): LocalBrowserFind => {
    const before = was ?? { text: ``, open: false, at: 0 };
    if (asked.do === `found`) {
        return { ...before, count: asked.count, at: asked.at };
    }
    const text = asked.do === `find` ? (asked.text ?? before.text) : before.text;
    const open = asked.do !== `findEnd`;
    // SAFETY: a frame's window is the global of its own page.
    const view = frame?.contentWindow as (Window & typeof globalThis) | null | undefined;
    const ranges = view == null ? undefined : rangesIn(view.document, open ? text : ``);
    const count = ranges?.length ?? before.count ?? 0;
    const step = asked.do === `findStep` ? (asked.back ? count - 2 : 0) : -1;
    const at = count === 0 ? 0 : step === -1 && ranges !== undefined ? 1 : ((before.at + Math.max(step, 0)) % count) + (step === -1 ? 0 : 1);
    if (view != null && ranges !== undefined) {
        mark(view, ranges, at);
    }
    return { text, open, at, ...(text === `` ? {} : { count }) };
};
