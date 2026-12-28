import { computed, type ComputedRef, onBeforeUnmount, onMounted, onScopeDispose, reactive, shallowReactive, watch } from "vue";
import {
    announceBrowserBar,
    askBrowserBarKeys,
    type BrowserBarDone,
    type BrowserBarField,
    type BrowserBarItem,
    type BrowserBarUnder,
    browserHasBar,
    browserHasControls,
    onBrowserBar,
} from "../../app/environments/presence/intenticBrowser";

// A VIEW'S CONTROLS ON THE BAR OVER THE PAGE. In a tab of Intentic Browser the row under the tabs has room over every page,
// and a view's own header under it was a second one: so a view there says what it would have in its header, and draws no
// header (2026-12-28). Each view says its own for as long as it is up, in the order it matters, since a narrow bar lists the
// last of it under a button; the shell's own stand after them (shell/browserBar.ts, which says all of it to the browser).
//
// What is pressed there and opens something opens it on the page, hung from where it was pressed (BarAnchor.vue): the
// browser draws names, bars and fields, and nothing a page made.

export interface BarControl extends Omit<BrowserBarItem, `field`> {
    readonly field?: Omit<BrowserBarField, `heard`> & {
        readonly write: (text: string) => void;
        /** Enter, or the arrows: on along what was found, or back. */
        readonly step?: (by: 1 | -1) => void;
        /** The arrow down, with the keyboard already in this page. */
        readonly enter?: () => void;
    };
    readonly press?: (under: BrowserBarUnder | undefined) => void;
    /** One of its choices, or of its field's switches. */
    readonly choose?: (choice: string) => void;
}

/** Whether a view's controls stand there, and not on the page. The same for as long as the page is up. */
export const barHasControls = browserHasControls;

const sources = shallowReactive(new Set<ComputedRef<readonly BarControl[]>>());

/** Has `controls` there while the caller is up; nothing where there is no such bar. Said as it is set up, so a view's stand
 *  before those of what it holds. */
export const useBarControls = (controls: () => readonly BarControl[]): void => {
    if (!barHasControls()) {
        return;
    }
    const own = computed(controls);
    sources.add(own);
    onScopeDispose(() => sources.delete(own));
};

/** Every view's. */
export const barControls = computed<readonly BarControl[]>(() => [...sources].flatMap((source) => source.value));

// How much of what was written in each field its view has read, which the browser numbers.
const heard = reactive(new Map<string, number>());

/** `control` as the browser is told of it: what it is, and not what it does. */
const itemOf = ({ press: _press, choose: _choose, field, ...item }: BarControl): BrowserBarItem => {
    if (field === undefined) {
        return item;
    }
    const { write: _write, step: _step, enter, ...said } = field;
    return { ...item, field: { ...said, heard: heard.get(item.id) ?? 0, ...(enter === undefined ? {} : { into: true }) } };
};

/** Does with one of `controls` what was done with it on the bar. */
const carryOut = (controls: readonly BarControl[], done: BrowserBarDone): void => {
    const control = controls.find(({ id }) => id === done.id);
    if (control === undefined) {
        return;
    }
    switch (done.is) {
        case `press`:
            control.press?.(done.under);
            return;
        case `choice`:
            control.choose?.(done.choice);
            return;
        case `text`:
            if (control.field !== undefined) {
                control.field.write(done.text);
                heard.set(done.id, done.nth);
            }
            return;
        case `key`:
            if (done.key === `down` && control.field?.enter !== undefined) {
                control.field.enter();
            } else {
                control.field?.step?.(done.key === `up` || done.back ? -1 : 1);
            }
    }
};

/** Has `controls` on the bar over this page while the caller is up, and does there what is done with them: said once for a whole
 *  page, by the shell or by a page that has none. Nothing where there is no bar. */
export const useBarOver = (controls: ComputedRef<readonly BarControl[]>): void => {
    if (!browserHasBar()) {
        return;
    }
    const items = computed(() => controls.value.map(itemOf));
    let stop: (() => void) | undefined;
    onMounted(() => {
        stop = onBrowserBar((done) => carryOut(controls.value, done));
        // By what they say: most of what they are made from changes nothing there.
        watch(
            () => JSON.stringify(items.value),
            () => announceBrowserBar(items.value),
            { immediate: true },
        );
    });
    onBeforeUnmount(() => {
        stop?.();
        announceBrowserBar([]);
    });
};

/** Puts the keyboard in the field there that goes by `id`. */
export const focusBarField = askBrowserBarKeys;
