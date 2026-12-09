// The strip's far end: the window list in the full view, and in the person's own browser the one chip that stands for
// the agents' windows it leaves out.
import "@intentic/testing/dom";
import type { BrowserSession } from "@intentic/sandbox-contract/schemas/terminal";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick } from "vue";
import StripWindows from "./StripWindows.vue";

const window = (name: string, extra: Partial<BrowserSession> = {}): BrowserSession => ({
    name,
    label: name,
    server: `web`,
    running: true,
    activityAt: 0,
    pages: [{ id: `p`, url: `https://example.com/`, active: true }],
    ...extra,
});
const own = window(`browser-own`, { own: true });
const agent = window(`browser-agent`, { owner: `c1` });
const asking = window(`browser-asking`, { owner: `c2`, help: { requestId: `r1`, message: `Solve the captcha`, requestedAt: 0 } });

const mounted: App[] = [];
afterEach(async () => {
    for (const app of mounted.splice(0)) {
        app.unmount();
    }
    document.body.replaceChildren();
    await new Promise((resolve) => setTimeout(resolve));
});

const stage = async (props: { windows: readonly BrowserSession[]; personal: boolean; agents: readonly BrowserSession[] }) => {
    const show: string[] = [];
    const heard = { agents: 0, show };
    const host = document.createElement(`div`);
    document.body.append(host);
    const app = createApp({
        render: () =>
            h(StripWindows, {
                ...props,
                selected: own.name,
                webInFront: true,
                helpBehind: false,
                current: own,
                nameOf: (session: BrowserSession) => session.name,
                metaOf: () => ``,
                dotOf: () => `bg-success`,
                onAgents: () => (heard.agents += 1),
                onShow: (name: string) => heard.show.push(name),
            }),
    });
    app.use(PrimeVue);
    app.directive(`tooltip`, {});
    app.mount(host);
    mounted.push(app);
    await nextTick();
    return { host, heard };
};

describe(`the person's own browser`, () => {
    test(`stands for the agents' windows with one chip, counted and marked while one asks for a hand, which opens them`, async () => {
        const { host, heard } = await stage({ windows: [own], personal: true, agents: [agent, asking] });
        const chip = host.querySelector<HTMLButtonElement>(`[data-agents-windows]`);
        expect(chip?.textContent?.trim()).toBe(`2`);
        expect(chip?.querySelector(`.text-warning`)).not.toBeNull();
        // Never the window list beside it: the agents' windows are not this browser's to switch between.
        expect(host.querySelector(`[aria-haspopup="menu"]`)).toBeNull();
        chip?.click();
        expect(heard.agents).toBe(1);
    });

    test(`draws nothing at the end while no agent has a window open`, async () => {
        const { host } = await stage({ windows: [own], personal: true, agents: [] });
        expect(host.querySelector(`button`)).toBeNull();
    });
});

describe(`the full view`, () => {
    test(`lists every window once there is more than one, and no agents' chip`, async () => {
        const { host, heard } = await stage({ windows: [own, agent], personal: false, agents: [] });
        expect(host.querySelector(`[data-agents-windows]`)).toBeNull();
        const trigger = host.querySelector<HTMLButtonElement>(`[aria-haspopup="menu"]`);
        expect(trigger?.textContent?.trim()).toBe(`2`);
        trigger?.click();
        await nextTick();
        await nextTick();
        const rows = [...document.body.querySelectorAll<HTMLButtonElement>(`.ui-row-select`)];
        expect(rows.map((row) => row.textContent?.trim())).toEqual([own.name, agent.name]);
        rows[1]?.click();
        expect(heard.show).toEqual([agent.name]);
    });
});
