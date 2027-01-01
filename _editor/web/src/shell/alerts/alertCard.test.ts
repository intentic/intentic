import "@intentic/testing/dom";
import type { Alert } from "@intentic/sandbox-contract/schemas/alerts";
import { computed, h, nextTick, ref } from "vue";
import { alertChoice, alertWords, keepAlertDrafts, writeAlertWords } from "../../models/alerts/alertDrafts";
import AlertReplies from "./AlertReplies.vue";
import { mounting } from "../../testing/mounting";

const draw = mounting();
afterEach(() => {
    keepAlertDrafts(new Set());
});

const mount = async (render: () => ReturnType<typeof h>): Promise<HTMLElement> => {
    const root = draw(render);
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

it(`gives an alert with nothing to pick from one empty field, and what is typed there is what goes out`, async () => {
    const standing = alert({ choices: [] });
    const text = computed({ get: () => alertWords(standing), set: (words: string) => writeAlertWords(standing, words) });
    const root = await mount(() =>
        h(AlertReplies, { alert: standing, face: FACE, modelValue: text.value, "onUpdate:modelValue": (words: string) => (text.value = words) }),
    );
    expect(replies(root)).toEqual([`[]`]);

    const box = root.querySelector(`textarea`)!;
    box.value = `my own words`;
    box.dispatchEvent(new Event(`input`));
    await nextTick();
    expect(replies(root)).toEqual([`[my own words]`]);
    expect(alertWords(standing)).toBe(`my own words`);
});
