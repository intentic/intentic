import "@intentic/testing/dom";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { type App, createApp, nextTick, ref } from "vue";
import { hold, useNotifications } from "./notifications";
import NotificationHost from "./NotificationHost.vue";

let app: App | undefined;
let release: (() => void) | undefined;

afterEach(() => {
    app?.unmount();
    app = undefined;
    release?.();
    release = undefined;
    useNotifications().dismissReceipt();
    document.body.innerHTML = ``;
    jest.useRealTimers();
});

const mountHost = async (): Promise<HTMLElement> => {
    const root = document.createElement(`div`);
    document.body.append(root);
    app = createApp(NotificationHost);
    app.directive(`tooltip`, {});
    app.mount(root);
    await nextTick();
    return root;
};

// The lane's cards; the wrapper around them is the inert one (`pointer-events-none`).
const cardOf = (root: HTMLElement): Element => root.querySelector(`.pointer-events-auto`)!;
const buttonLabelled = (root: HTMLElement, label: string): HTMLButtonElement =>
    [...root.querySelectorAll(`button`)].find((button) => button.textContent?.includes(label))!;

// A receipt dismissed by Undo while hovered never fires mouseleave, so the dwell flag is stuck true; every later
// receipt is born paused until the card is hovered and released again.
it(`retires a receipt raised after an earlier one was dismissed under the pointer`, async () => {
    jest.useFakeTimers();
    const { say, receipt } = useNotifications();
    const root = await mountHost();

    say(`3 files deleted`, () => {});
    await nextTick();
    // Undo can only be pressed with the pointer on the card.
    cardOf(root).dispatchEvent(new MouseEvent(`mouseenter`));
    await nextTick();
    buttonLabelled(root, `Undo`).click();
    await nextTick();
    // Checked via the store, not the DOM: jsdom never resolves the leave transition, leaving stale text either way.
    expect(receipt.value).toBeUndefined();

    say(`Path copied`);
    await nextTick();
    expect(receipt.value?.title).toBe(`Path copied`);

    // Past the longest dwell either tone can ask for.
    await advanceTimersByTimeAsync(20_000);
    expect(receipt.value).toBeUndefined();
});

it(`holds a receipt for as long as the pointer is on it`, async () => {
    jest.useFakeTimers();
    const { say, receipt } = useNotifications();
    const root = await mountHost();

    say(`3 files deleted`, () => {});
    await nextTick();
    cardOf(root).dispatchEvent(new MouseEvent(`mouseenter`));
    await nextTick();

    await advanceTimersByTimeAsync(20_000);
    expect(receipt.value?.title).toBe(`3 files deleted`);

    // Leaving starts the dwell instead of ending the receipt immediately.
    cardOf(root).dispatchEvent(new MouseEvent(`mouseleave`));
    await nextTick();
    expect(receipt.value?.title).toBe(`3 files deleted`);
    await advanceTimersByTimeAsync(20_000);
    expect(receipt.value).toBeUndefined();
});

// A closed terminal's Undo works for ten seconds; a card gone at seven would take the way back with it.
it(`stands a receipt for as long as it asks, when its action has a deadline of its own`, async () => {
    jest.useFakeTimers();
    const { report, receipt } = useNotifications();
    await mountHost();

    report({ title: `Closed cargo`, lasts: 9_500 });
    await nextTick();
    await advanceTimersByTimeAsync(9_000);
    expect(receipt.value?.title).toBe(`Closed cargo`);
    await advanceTimersByTimeAsync(600);
    expect(receipt.value).toBeUndefined();
});

// A press that started work and drew nothing was pressed again and again: the button holds itself until the work settles.
it(`holds an action's button while the work it started is out, and takes no second press`, async () => {
    let finish: (() => void) | undefined;
    const run = jest.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    release = hold(`press-test`, () => ({ kind: `condition`, title: `Image built`, detail: `Restarting takes about 30 seconds.`, actions: [{ label: `Restart now`, run }] }));
    const root = await mountHost();

    buttonLabelled(root, `Restart now`).click();
    await nextTick();
    buttonLabelled(root, `Restart now`).click();
    await nextTick();

    expect(run).toHaveBeenCalledTimes(1);
    expect(buttonLabelled(root, `Restart now`).disabled).toBe(true);
    finish?.();
    await nextTick();
});

// Restart now on a held card is answered by that card turning into the restart under way, in the same frame, rather
// than by it leaving and another arriving: the reader's eye is already on it.
it(`turns one story's card into its next moment in place`, async () => {
    const moment = ref<`held` | `restarting`>(`held`);
    const stopHeld = hold(`story-held`, () => (moment.value === `held` ? { kind: `condition`, title: `Image built`, story: `restart` } : undefined));
    const stopUnderWay = hold(`story-under-way`, () =>
        moment.value === `restarting` ? { kind: `condition`, title: `Restarting onto your new build`, spin: true, story: `restart` } : undefined,
    );
    release = (): void => {
        stopHeld();
        stopUnderWay();
    };
    const root = await mountHost();
    const frame = cardOf(root);

    moment.value = `restarting`;
    await nextTick();

    expect(cardOf(root)).toBe(frame);
    expect(frame.textContent).toContain(`Restarting onto your new build`);
    expect(frame.textContent).not.toContain(`Image built`);
    expect(frame.querySelector(`.lane-moment`)).not.toBeNull();
});

it(`keeps two cards of one story apart when both are up at once`, async () => {
    const stopOne = hold(`story-one`, () => ({ kind: `condition`, title: `One`, story: `restart` }));
    const stopTwo = hold(`story-two`, () => ({ kind: `condition`, title: `Two`, story: `restart` }));
    release = (): void => {
        stopOne();
        stopTwo();
    };
    const root = await mountHost();

    expect(root.querySelectorAll(`.pointer-events-auto`)).toHaveLength(2);
    expect(root.textContent).toContain(`One`);
    expect(root.textContent).toContain(`Two`);
});

it(`updates a network-backed condition without inserting a probe card`, async () => {
    const message = ref(`Connecting`);
    release = hold(`network-test`, () => ({ kind: `condition`, title: message.value }));
    const root = document.createElement(`div`);
    document.body.append(root);
    app = createApp(NotificationHost);
    app.directive(`tooltip`, {});
    app.mount(root);
    await nextTick();

    const inserted: Element[] = [];
    const observer = new MutationObserver((records) => {
        for (const record of records) {
            for (const node of record.addedNodes) {
                if (node instanceof Element && node.getAttribute(`role`) === `status`) {
                    inserted.push(node);
                }
            }
        }
    });
    observer.observe(root, { childList: true, subtree: true });

    message.value = `Connected`;
    await nextTick();
    observer.disconnect();

    expect(root.textContent).toContain(`Connected`);
    expect(inserted).toEqual([]);
});
