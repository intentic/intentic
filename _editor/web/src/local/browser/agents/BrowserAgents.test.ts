// The Agents card as a sandbox's agent meets it: it opens on the question by itself, takes the answer, and goes.
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { installI18n } from "@intentic/ui/i18n";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, createApp, h, ref } from "vue";
import type { LocalBrowserAgents, LocalBrowserAsk, LocalBrowserHost, LocalBrowserScript } from "../../../app/environments/localHost";
import BrowserAgents from "./BrowserAgents.vue";

const HERE = `https://shop.example`;
const from = { name: `Bright Harbor`, host: `a.sbx.example` };
const site: LocalBrowserAsk = { ...from, id: 1, kind: `site`, site: HERE, why: `To check the order.` };
const pay: LocalBrowserAsk = { ...from, id: 2, kind: `deed`, site: HERE, about: `${HERE}/cart`, deed: { kind: `click`, what: `Pay` } };

let app: App | undefined;
// Nothing has a box here, and a card whose anchor has none takes it for gone and closes.
beforeEach(() => jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockReturnValue(new DOMRect(0, 0, 24, 24)));
afterEach(() => {
    app?.unmount();
    jest.restoreAllMocks();
});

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
            return `ask` in of ? { source: `one();\nthree();`, previous: `one();\ntwo();` } : { source: `one();` };
        },
        turnScript: async (id, on) => void answers.push([`turn`, id, on]),
        removeScript: async (id) => void answers.push([`remove`, id]),
        clearAgentActivity: async () => void answers.push([`clear`]),
    });
    document.body.innerHTML = `<div id="at"></div>`;
    const card = ref<{ open: () => void }>();
    app = createApp({ render: () => h(BrowserAgents, { ref: card, host, url: `${HERE}/a`, menu: undefined }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
    installI18n(app);
    app.mount(`#at`);
    await waitFor(() => expect(answers).toEqual([[`watch`, true]]));
    return {
        answers,
        open: () => card.value?.open(),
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

it(`opens on a question that was waiting before the browser came up`, async () => {
    await mount({ asks: [pay], sites: { [HERE]: `act` } });
    await waitFor(() => expect(questions()).toEqual([`Bright Harbor asks to click “Pay”`]));
    expect(document.querySelectorAll(`[data-agent-site]`)).toHaveLength(1);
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

it(`lists the scripts agents left, saying why one does not run`, async () => {
    const script: LocalBrowserScript = { ...sizes, id: `s1`, by: from.name, on: true, stopped: null, lastError: null };
    const card = await mount({
        sites: { [HERE]: `act` },
        scripts: [
            script,
            { ...script, id: `s2`, name: `Broken`, lastError: `x is not defined` },
            { ...script, id: `s3`, name: `Elsewhere`, stopped: { why: `site`, site: `https://b.example` } },
        ],
    });
    card.open();
    const rows = (): (string | undefined)[][] =>
        [...document.querySelectorAll(`[data-browser-script] > button:first-child`)].map((row) =>
            [...row.children].map((line) => line.textContent?.trim()),
        );
    await waitFor(() =>
        expect(rows()).toEqual([
            [`Sizes`, `shop.example`],
            [`Broken`, `x is not defined`],
            [`Elsewhere`, `b.example is not allowed`],
        ]),
    );
    press(`Remove: Broken`);
    await waitFor(() => expect(card.answers.at(-1)).toEqual([`remove`, `s2`]));
});

it(`tells what agents did, newest first, and which of it was refused`, async () => {
    const card = await mount({
        sites: { [HERE]: `act` },
        activity: [
            { at: Date.now(), by: from.name, tool: `click`, what: `Pay`, site: HERE, ok: false },
            { at: Date.now(), by: `Claude Code`, tool: `read`, site: HERE, ok: true },
            { at: Date.now(), by: `Claude Code`, tool: `juggle`, what: `three`, ok: true },
        ],
    });
    card.open();
    await waitFor(() => expect(document.body.textContent).toContain(`Activity`));
    press(`Activity`);
    const lines = (): string[][] =>
        [...document.querySelectorAll(`[data-browser-done]`)].map((line) => [
            line.querySelector(`[role="img"]`)?.getAttribute(`aria-label`) ?? ``,
            line.querySelector(`[title]`)?.textContent?.trim() ?? ``,
            line.children[1]?.textContent?.trim() ?? ``,
        ]);
    await waitFor(() =>
        expect(lines()).toEqual([
            [`Not done`, `Clicked “Pay”`, `shop.example · Bright Harbor`],
            [`Done`, `Read the page`, `shop.example · Claude Code`],
            // One a newer file server did, by the tool's own name.
            [`Done`, `juggle three`, `Claude Code`],
        ]),
    );
    press(`Clear`);
    await waitFor(() => expect(card.answers.at(-1)).toEqual([`clear`]));
});
