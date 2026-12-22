// Where data goes, by the guardrails' posture. Under Secure it is the officer's errand: the office's open questions lead,
// and a transfer outside the EEA is a warning. Under Comfort nothing is asked: Simple is who receives what, and the
// questions and facts are plain lines under Advanced.
import "@intentic/testing/dom";
import type { DataFlow } from "@intentic/sandbox-contract/schemas/compliance";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick } from "vue";
import PlacesView from "./PlacesView.vue";

const flow = (id: string, extra: Partial<DataFlow>): DataFlow => ({
    id,
    group: `models`,
    kind: `model-provider`,
    name: id,
    hosts: [],
    active: true,
    personalData: `yes`,
    shield: `none`,
    ...extra,
});
const flows = [
    flow(`model-provider:claude`, { operator: `Anthropic PBC`, region: `US`, thirdCountry: true }),
    flow(`platform-link`, { group: `platform`, kind: `platform-link`, name: `Intentic`, operator: `Intentic`, question: `platform-region` }),
    flow(`webchat`, { group: `messaging`, kind: `webchat`, name: `web chat`, active: false }),
];

let app: App | undefined;
const mount = async (view: { recommends: boolean; advanced: boolean }): Promise<string> => {
    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp({ render: () => h(PlacesView, { flows, faceOf: () => undefined, ...view }) });
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(element);
    await nextTick();
    return element.textContent ?? ``;
};
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

it(`names who receives what under Comfort, with no question and nothing about the EEA`, async () => {
    const text = await mount({ recommends: false, advanced: false });
    expect(text).toContain(`AI models`);
    expect(text).toContain(`Anthropic PBC`);
    expect(text).not.toMatch(/open question|Where does Intentic|outside the EEA|not shielded|Chat on your website/u);
});

it(`keeps every fact under Comfort's Advanced, each question on its own place's row`, async () => {
    const text = await mount({ recommends: false, advanced: true });
    expect(text).toContain(`outside the EEA (US)`);
    expect(text).toContain(`Left blank in your documents: Where does Intentic keep account data?`);
    expect(text).toContain(`Chat on your website`);
    expect(text).not.toContain(`open question`);
});

it(`leads with the office's questions under Secure`, async () => {
    const text = await mount({ recommends: true, advanced: false });
    expect(text).toContain(`1 open question for your office`);
    expect(text).toContain(`outside the EEA (US)`);
    expect(text).not.toContain(`Left blank in your documents`);
});
