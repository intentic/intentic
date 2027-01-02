import { emptySignIn, hasSignInCandidate, setInputValue } from "./password-heuristics.js";

// A SIGN-IN FILLED WITHOUT ANYBODY ASKING, where Passwords says a fill needs no yes of the person's (`unasked`: Intentic OS
// in Comfort). What a browser that does this gets wrong is that a page then has the password the moment it is opened, in a
// tab nobody looks at, too. So nothing is filled before the person is there: the first move of the mouse, the first key or
// the first touch on this page while it is on the screen. They are about to click Sign in, so they never wait for it.
//
// A page that opens under a mouse at rest hears of it as a move, from the system itself. So where the mouse is first heard of
// is where it was, and it moved once it is somewhere else.
//
// One field is filled once. Whoever empties it means to.

export interface KeptSignIn {
    readonly name: string;
    readonly title: string;
    readonly username?: string;
}
export type KeptAnswer = { readonly ok: true; readonly items: readonly KeptSignIn[]; readonly unasked?: boolean } | { readonly ok: false };
export type FillAnswer = { readonly ok: true; readonly username?: string; readonly password: string } | { readonly ok: false };

export interface Asks {
    readonly candidates: () => Promise<KeptAnswer>;
    readonly fill: (name: string) => Promise<FillAnswer>;
    /** The user name this sign-in's first step took, when this is its second. */
    readonly stepUsername: () => string | undefined;
}

const PRESENT = ["pointermove", "pointerdown", "keydown", "touchstart"] as const;
// Pages draw their sign-in when they like, many of them long after they loaded.
const LOOKS_AGAIN_MS = 200;

/**
 * Which of the kept sign-ins this page means: the one for the user name that is there already, else the one used last. Where
 * the page has nowhere to say whose password it takes, only one that stands alone. Pure.
 */
export const meant = (items: readonly KeptSignIn[], named: string | undefined, saysWho: boolean): KeptSignIn | undefined => {
    const wanted = named?.trim().toLowerCase() ?? "";
    if (wanted !== "") {
        return items.find((item) => item.username?.toLowerCase() === wanted);
    }
    return saysWho || items.length === 1 ? items[0] : undefined;
};

/** Fills this page's sign-ins as they appear, once the person is there. A page's own script can make such an event too, and is nobody. */
export const fillByItself = (doc: Document, asks: Asks, isPerson: (event: Event) => boolean = (event) => event.isTrusted): void => {
    const done = new WeakSet<HTMLInputElement>();
    let kept: Promise<KeptAnswer> | undefined;
    let waits: ReturnType<typeof setTimeout> | undefined;
    // When no password or username input exists in the document yet, style/class/hidden changes alone cannot create one.
    let hadCandidate = false;
    const mayIntroduceInput = (records: readonly MutationRecord[]): boolean => {
        for (const record of records) {
            if (record.type === "childList") {
                if (record.addedNodes.length > 0) {
                    return true;
                }
            } else if (record.attributeName === "type" && record.target instanceof HTMLInputElement) {
                return true;
            }
        }
        return false;
    };
    const watching = new MutationObserver((records) => {
        if (waits !== undefined || (!hadCandidate && !mayIntroduceInput(records))) {
            return;
        }
        waits = setTimeout(() => {
            waits = undefined;
            void look();
        }, LOOKS_AGAIN_MS);
    });

    const look = async (): Promise<void> => {
        hadCandidate = hasSignInCandidate(doc);
        const found = hadCandidate ? emptySignIn(doc) : undefined;
        const field = found?.password ?? found?.username;
        if (found === undefined || field === undefined || done.has(field)) {
            return;
        }
        // Said before anything is asked, so that a page which changes meanwhile asks once.
        done.add(field);
        kept ??= asks.candidates();
        const answer = await kept;
        if (!answer.ok || answer.unasked !== true || answer.items.length === 0) {
            watching.disconnect();
            return;
        }
        const own = found.username?.value.trim() ?? "";
        const one = meant(answer.items, own === "" ? (found.username === undefined ? asks.stepUsername() : undefined) : own, found.username !== undefined);
        if (one === undefined) {
            return;
        }
        const filled = found.password === undefined ? undefined : await asks.fill(one.name);
        // Typed in while it was asked for: theirs stays.
        if (!field.isConnected || field.value !== "" || filled?.ok === false) {
            return;
        }
        const username = filled?.username ?? one.username;
        if (found.username !== undefined && found.username.value === "" && username !== undefined) {
            setInputValue(found.username, username);
        }
        if (found.password !== undefined && filled !== undefined) {
            setInputValue(found.password, filled.password);
        }
    };

    let mouseAt: string | undefined;
    const moved = (event: Event): boolean => {
        const { screenX, screenY } = event as MouseEvent;
        const before = mouseAt;
        mouseAt = `${screenX},${screenY}`;
        return before !== undefined && before !== mouseAt;
    };

    const here = (event: Event): void => {
        if (!isPerson(event) || doc.visibilityState !== "visible" || (event.type === "pointermove" && !moved(event))) {
            return;
        }
        for (const kind of PRESENT) {
            doc.removeEventListener(kind, here, true);
        }
        watching.observe(doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class", "hidden", "type"] });
        void look();
    };
    for (const kind of PRESENT) {
        doc.addEventListener(kind, here, { capture: true, passive: true });
    }
};
