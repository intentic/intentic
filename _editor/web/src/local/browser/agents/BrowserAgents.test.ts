// The Agents card as a sandbox's agent meets it: it opens on the question by itself, takes the answer, and goes.
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import type { LocalBrowserAgents, LocalBrowserAsk, LocalBrowserHost } from "../../../app/environments/localHost";
import { mounting } from "../../../testing/mounting";
import BrowserAgents from "./BrowserAgents.vue";

const HERE = `https://shop.example`;
const from = { name: `Bright Harbor`, host: `a.sbx.example` };
const site: LocalBrowserAsk = { ...from, id: 1, kind: `site`, site: HERE, why: `To check the order.` };

const mountCard = mounting();
// Nothing has a box here, and a card whose anchor has none takes it for gone and closes.
beforeEach(() => jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockReturnValue(new DOMRect(0, 0, 24, 24)));
afterEach(() => jest.restoreAllMocks());

const mount = async (first: Partial<LocalBrowserAgents> = {}) => {
    let now: LocalBrowserAgents = {
        paused: false,
        sites: {},
        sandboxes: [{ ...from, url: `https://${from.host}`, state: `open` }],
        asks: [],
        scripts: [],
        activity: [],
        ...first,
    };
    let told: ((agents: LocalBrowserAgents) => void) | undefined;
    let asked: (() => void) | undefined;
    const answers: unknown[] = [];
    const host = unstubbed<LocalBrowserHost>(`host`, {
        agents: async () => now,
        watchAgents: async (on) => void answers.push([`watch`, on]),
        onAgents: (heard) => {
            told = heard;
            return () => undefined;
        },
        onAgentsAsk: (heard) => {
            asked = heard;
            return () => undefined;
        },
        answerAgents: async (id, answer) => {
            answers.push([id, answer]);
            now = { ...now, asks: now.asks.filter((ask) => ask.id !== id) };
            told?.(now);
        },
        scriptCode: async (of) => {
            answers.push([`code`, of]);
            return `ask` in of ? { source: `one();\nthree();`, previous: `one();\ntwo();` } : { source: `` };
        },
    });
    mountCard(BrowserAgents, { host, url: `${HERE}/a`, menu: undefined }, { plugins: [(app) => app.use(PrimeVue)] });
    await waitFor(() => expect(answers).toEqual([[`watch`, true]]));
    return {
        answers,
        ask: (asks: readonly LocalBrowserAsk[]) => {
            now = { ...now, asks };
            told?.(now);
            asked?.();
        },
    };
};
const questions = (): (string | null)[] => [...document.querySelectorAll(`[data-agent-ask]`)].map((ask) => ask.getAttribute(`aria-label`));
const button = (label: string): HTMLButtonElement | undefined =>
    [...document.querySelectorAll<HTMLButtonElement>(`[data-agent-ask] button`)].find((candidate) => candidate.textContent?.trim() === label);

it(`opens on what a sandbox's agent asks, and goes once it is answered`, async () => {
    const card = await mount();
    expect(questions()).toEqual([]);
    card.ask([site]);
    await waitFor(() => expect(questions()).toEqual([`Bright Harbor asks to use shop.example`]));
    expect(document.body.textContent).toContain(`To check the order.`);
    expect(document.querySelector(`[data-agent-site]`), `the site is not also listed as off`).toBeNull();
    // A press meant for the page under it is no answer.
    expect(button(`Read`)?.disabled).toBe(true);
    await waitFor(() => expect(button(`Read`)?.disabled).toBe(false));
    button(`Read`)?.click();
    await waitFor(() => expect(questions()).toEqual([]));
    expect(card.answers.at(-1)).toEqual([1, `read`]);
});

it(`is a mark on every site, lit where agents may work on it, and none on Intentic's own`, async () => {
    const mark = (): Element | null => document.querySelector(`button[aria-label="Agents"]`);
    await mount();
    expect(mark()?.querySelector(`.text-link`)).toBeNull();
    mountCard.unmount();
    await mount({ sites: { [HERE]: `read` } });
    await waitFor(() => expect(mark()?.querySelector(`.text-link`)).not.toBeNull());
    mountCard.unmount();
    await mount({ sandboxes: [{ ...from, url: HERE, state: `open` }] });
    await waitFor(() => expect(mark()).toBeNull());
});

it(`opens on a question that was waiting before the browser came up`, async () => {
    await mount({ asks: [site] });
    await waitFor(() => expect(questions()).toHaveLength(1));
});

const sizes = { name: `Sizes`, version: `1.2`, description: ``, sites: [HERE] };
const press = (label: string): void =>
    [...document.querySelectorAll<HTMLButtonElement>(`button`)]
        .find((one) => (one.getAttribute(`aria-label`) ?? one.textContent?.trim()) === label)
        ?.click();

it(`shows what an update changes, and takes the answer where the reading ends`, async () => {
    const card = await mount();
    card.ask([{ ...from, id: 3, kind: `script`, script: sizes, update: true }]);
    await waitFor(() => expect(questions()).toEqual([`Bright Harbor asks to update “Sizes”`]));
    press(`See the changes`);
    await waitFor(() => expect(document.querySelector(`[role="dialog"] pre`)?.textContent).toBe(`  one();- two();+ three();`));
    expect(questions(), `one place to answer at a time`).toEqual([]);
    press(`Update`);
    await waitFor(() => expect(card.answers.at(-1)).toEqual([3, `yes`]));
    expect(card.answers).toContainEqual([`code`, { ask: 3 }]);
    await waitFor(() => expect(document.querySelector(`[role="dialog"] pre`)).toBeNull());
});
