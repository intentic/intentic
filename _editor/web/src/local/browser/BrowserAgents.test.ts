// The Agents card as a sandbox's agent meets it: it opens on the question by itself, takes the answer, and goes.
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { installI18n } from "@intentic/ui/i18n";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, createApp, h } from "vue";
import type { LocalBrowserAgents, LocalBrowserAsk, LocalBrowserHost } from "../../app/environments/localHost";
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
    });
    document.body.innerHTML = `<div id="at"></div>`;
    app = createApp({ render: () => h(BrowserAgents, { host, url: `${HERE}/a`, menu: undefined }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
    installI18n(app);
    app.mount(`#at`);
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

it(`opens on a question that was waiting before the browser came up`, async () => {
    await mount({ asks: [pay], sites: { [HERE]: `act` } });
    await waitFor(() => expect(questions()).toEqual([`Bright Harbor asks to click “Pay”`]));
    expect(document.querySelectorAll(`[data-agent-site]`)).toHaveLength(1);
});
