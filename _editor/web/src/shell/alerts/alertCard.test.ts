import "@intentic/testing/dom";
import type { Alert } from "@intentic/sandbox-contract/schemas/alerts";
import { type App, createApp, h, nextTick, ref } from "vue";
import { alertChoice, keepAlertDrafts } from "../../models/alerts/alertDrafts";
import AlertReplies from "./AlertReplies.vue";
import AlertSource from "./AlertSource.vue";

let app: App | undefined;
afterEach(() => {
    app?.unmount();
    app = undefined;
    keepAlertDrafts(new Set());
    document.body.innerHTML = ``;
});

const mount = async (render: () => ReturnType<typeof h>): Promise<HTMLElement> => {
    const root = document.createElement(`div`);
    document.body.append(root);
    app = createApp({ render });
    app.directive(`tooltip`, {});
    app.mount(root);
    await nextTick();
    return root;
};

const THEO = { name: `Theo`, handle: `@theo` };
const alert = (over: Partial<Alert> = {}): Alert => ({
    id: `one`,
    title: `@theo posted on X`,
    action: `Reply`,
    otherwise: `the first reply above goes out for you`,
    choices: [
        { id: `a`, text: `first` },
        { id: `b`, text: `second` },
        { id: `c`, text: `third` },
    ],
    source: {
        url: `https://x.com/theo/status/1`,
        quote: `we rewrote the release notes\n\nagain`,
        author: THEO,
        quoted: { author: { name: `Ada` }, text: `nobody reads them` },
        media: [{ kind: `picture`, url: `https://pbs.twimg.com/media/a.jpg`, alt: `A chart` }],
        counts: { replies: 1, likes: 1480 },
    },
    state: `open`,
    raisedAt: 0,
    expiresAt: 900_000,
    ...over,
});

const FACE = { name: `Anna`, src: undefined };
// Every reply in the order it is drawn, the one in the box in brackets.
const replies = (root: HTMLElement): string[] =>
    [...root.querySelectorAll<HTMLElement>(`[role="group"] > *`)].map((row) => {
        const box = row.querySelector(`textarea`);
        return box === null ? (row.textContent ?? ``).trim() : `[${box.value}]`;
    });

it(`opens a picked reply where it stands, so "the first reply" is still the first one on the card`, async () => {
    const text = ref(`first`);
    const standing = alert();
    const root = await mount(() =>
        h(AlertReplies, { alert: standing, face: FACE, modelValue: text.value, "onUpdate:modelValue": (words: string) => (text.value = words) }),
    );
    expect(replies(root)).toEqual([`[first]`, `second`, `third`]);

    root.querySelectorAll<HTMLButtonElement>(`button`)[1]!.click();
    text.value = `third`;
    await nextTick();
    await nextTick();
    expect(alertChoice(standing)).toBe(`c`);
    expect(replies(root)).toEqual([`first`, `second`, `[third]`]);
    // The press was a choice to write in, so the caret goes with it.
    expect(document.activeElement).toBe(root.querySelector(`textarea`));
});

it(`draws somebody's post as theirs: who, their words by paragraph, the picture, the quoted post and what it gathered`, async () => {
    const root = await mount(() => h(AlertSource, { alert: alert(), now: 0 }));
    expect(root.textContent).toContain(`Theo`);
    expect(root.textContent).toContain(`@theo`);
    // The author says it already.
    expect(root.textContent).not.toContain(`posted on X`);
    expect([...root.querySelectorAll(`p > span.block`)].map((paragraph) => paragraph.textContent)).toEqual([
        `we rewrote the release notes`,
        `again`,
        `nobody reads them`,
    ]);
    expect(root.querySelector(`img[alt="A chart"]`)?.closest(`a`)?.getAttribute(`href`)).toBe(`https://x.com/theo/status/1`);
    expect([...root.querySelectorAll(`[role="img"][aria-label]`)].map((mark) => mark.getAttribute(`aria-label`))).toEqual(
        expect.arrayContaining([`1 reply`, `1480 likes`]),
    );
});

it(`keeps the title of a thing nobody wrote, and only the words of one already answered`, async () => {
    const thing = await mount(() => h(AlertSource, { alert: alert({ title: `The price drops`, source: { quote: `400 shirts` } }), now: 0 }));
    expect(thing.textContent).toContain(`The price drops`);
    app?.unmount();
    const answered = await mount(() => h(AlertSource, { alert: alert({ state: `answered` }), now: 0, brief: true }));
    // Run on as one, so its two lines hold as much of it as fits.
    expect(answered.querySelector(`p`)?.textContent).toBe(`we rewrote the release notes again`);
    expect(answered.textContent).not.toContain(`nobody reads them`);
    expect(answered.querySelector(`img[alt="A chart"]`)).toBeNull();
});
