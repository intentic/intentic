import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { nextTick, reactive } from "vue";
import { mounting } from "../../testing/mounting";
import { allOptions, chipsOf, filterSections, isFamily, type PickSection, rowsOf, stateOf, withValues } from "./multiPick";

const { default: MultiPick } = await import("./MultiPick.vue");

/* THE RULES, read off data: what a search keeps, which picks read as one chip, and what a header picks. */

const SECTIONS: PickSection[] = [
    {
        key: `connections`,
        label: `Connections`,
        entries: [
            { value: `c:github`, label: `github` },
            {
                family: `Reddit`,
                label: `Social`,
                lead: `c:reddit-a`,
                options: [
                    { value: `c:reddit-a`, label: `reddit-a` },
                    { value: `c:reddit-b`, label: `reddit-b` },
                ],
            },
            { value: `c:npmjs`, label: `npmjs`, note: `registry` },
        ],
    },
    { key: `secrets`, label: `Stored secrets`, entries: [{ value: `s:DATABASE_URL`, label: `DATABASE_URL`, mono: true }] },
];

it.each([
    [`a family's name, though no member says it`, `social`, [`reddit-a`, `reddit-b`]],
    [`one member of a family`, `reddit-b`, [`reddit-b`]],
    [`an option's note`, `registry`, [`npmjs`]],
    [`a section's name, too broad a word to search by`, `stored`, []],
    [`nothing`, `  `, [`github`, `reddit-a`, `reddit-b`, `npmjs`, `DATABASE_URL`]],
])(`searches by %s`, (_what, query, labels) => {
    const kept = filterSections(SECTIONS, query);
    expect(allOptions(kept).map((option) => option.label)).toEqual(labels);
    expect(kept.every((section) => section.entries.length > 0)).toBe(true);
});

it(`keeps a family narrowed by a search a family`, () => {
    const [entry] = filterSections(SECTIONS, `reddit-b`)[0]?.entries ?? [];
    expect(entry !== undefined && isFamily(entry)).toBe(true);
});

it.each([
    [`a whole family once`, [`c:reddit-a`, `c:reddit-b`, `s:DATABASE_URL`], [`Social×2`, `DATABASE_URL`]],
    [`a whole section once, over the families in it`, [`c:github`, `c:reddit-a`, `c:reddit-b`, `c:npmjs`], [`Connections×4`]],
    [`a family picked in part pick by pick, in the list's order`, [`c:npmjs`, `c:reddit-b`], [`reddit-b`, `npmjs`]],
    [`a one-item section by its item`, [`s:DATABASE_URL`], [`DATABASE_URL`]],
])(`says %s`, (_what, picked, chips) => {
    const said = chipsOf(SECTIONS, new Set(picked));
    expect(said.map((chip) => `${chip.label}${chip.count === undefined ? `` : `×${chip.count}`}`)).toEqual(chips);
    // What a chip's press takes off is what it says it holds.
    expect(said.flatMap((chip) => chip.values).toSorted()).toEqual(picked.toSorted());
});

it(`makes a section with several a header that picks it, and one with a single option a bare label`, () => {
    expect(rowsOf(SECTIONS).flatMap((row) => (row.kind === `option` ? [] : [`${row.kind}:${row.key}`]))).toEqual([
        `section:s:connections`,
        `family:f:connections:Reddit`,
        `label:l:secrets`,
    ]);
});

it(`reads a set as none, some or all picked, and adds or takes it off leaving the rest`, () => {
    expect([[], [`b`], [`a`, `b`, `c`]].map((picked) => stateOf([`a`, `b`], new Set(picked)))).toEqual([`none`, `some`, `all`]);
    expect(withValues([`x`, `a`], [`a`, `b`], true)).toEqual([`x`, `a`, `b`]);
    expect(withValues([`x`, `a`, `b`], [`a`, `b`], false)).toEqual([`x`]);
});

/* THE COMPONENT, past the length that keeps a tick per row: the panel holds only what is picked, and the rest is found in
   the list it opens. */

const identities = Array.from({ length: 9 }, (_, index) => ({ value: `id-${index + 1}`, label: `mailbox${index + 1}` }));
const LONG: PickSection[] = [
    {
        key: `connections`,
        label: `Connections`,
        entries: [
            { value: `npmjs`, label: `npmjs` },
            { family: `Identity`, label: `Identity`, lead: `id-1`, options: identities },
            { value: `discord`, label: `discord` },
            { value: `github`, label: `github` },
        ],
    },
];

const mount = mounting();

// The overlay measures its anchor and closes on one of no size, which is every element here.
beforeEach(() => jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockReturnValue(new DOMRect(0, 0, 320, 32)));
afterEach(() => jest.restoreAllMocks());

const settle = async (): Promise<void> => {
    for (let tick = 0; tick < 4; tick += 1) {
        await nextTick();
    }
};

const picker = (picked: string[] = []) => {
    const props = reactive({
        sections: LONG,
        picked,
        searchLabel: `Find a connection or secret`,
        typed: (query: string) => (query.includes(`.`) ? { value: query, label: query, mono: true } : undefined),
        onChange: (next: string[]) => {
            props.picked = next;
        },
    });
    mount(MultiPick, props, { plugins: [(app) => app.use(PrimeVue)] });
    const press = async (selector: string, text = ``): Promise<void> => {
        [...document.querySelectorAll<HTMLButtonElement>(selector)].find((button) => button.textContent?.includes(text))?.click();
        await settle();
    };
    return {
        props,
        press,
        open: () => press(`button[aria-haspopup=listbox]`),
        type: async (words: string): Promise<void> => {
            const field = document.querySelector<HTMLInputElement>(`[role=dialog] input`)!;
            field.value = words;
            field.dispatchEvent(new Event(`input`));
            await settle();
        },
        options: () => [...document.querySelectorAll(`[role=option]`)].map((row) => row.textContent?.trim()),
    };
};

it(`picks a whole family from its header, and takes one pick back from its chip`, async () => {
    const { props, press, open } = picker([`npmjs`]);
    await open();
    await press(`[role=option]`, `Identity`);
    expect(props.picked).toEqual([`npmjs`, ...identities.map((identity) => identity.value)]);
    await press(`button[aria-label="Remove npmjs"]`);
    expect(props.picked).toEqual(identities.map((identity) => identity.value));
});

it(`picks only what a search shows, and what was typed where the list lacks it`, async () => {
    const { props, press, open, type, options } = picker();
    await open();
    await type(`git`);
    expect(options()).toEqual([`github`]);
    await press(`[role=dialog] button`, `Pick the 1 shown`);
    expect(props.picked).toEqual([`github`]);
    await type(`org.example.notes`);
    expect(options()).toEqual([`org.example.notes`]);
    await press(`[role=option]`);
    expect(props.picked).toEqual([`github`, `org.example.notes`]);
});
