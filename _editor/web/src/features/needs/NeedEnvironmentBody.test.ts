// An approved tool's chat card takes the Environment card's own next step in place (DeviceApplyStep, HostedRebuild), led
// by a line naming that step, so no button there says "Rebuild" and only opens another page. Only a lane nothing in a
// chat can press links to the Environment card, and says so on the button.
import "@intentic/testing/dom";
import type { EnvironmentNeed } from "@intentic/sandbox-contract/schemas/environment";
import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import type { RebuildRoute } from "../../models/sandbox/environment/rebuildRoute";
import { IconStub } from "@intentic/ui/testing";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { type App, createApp, defineComponent, h, ref } from "vue";

const route = ref<RebuildRoute | undefined>(`device`);
const pending = ref<{ content: string; hash: string } | undefined>({ content: `RUN true`, hash: `sha256:abc` });
const liveOffered = ref(true);
// allow(editor-module-mock): the needs store reaches the daemon; Approve's press is not this suite's subject.
jest.doMock(`../../models/needs/useNeeds`, () => ({ useNeeds: () => ({ answer: { mutateAsync: jest.fn() } }) }));
// allow(editor-module-mock): the answer's ledger reaches the operations store; this suite is about what the card draws.
jest.doMock(`./needAnswer`, () => ({ useNeedAnswer: () => ({ busy: ref(false), notice: ref(undefined), answer: jest.fn() }) }));
// allow(editor-module-mock): the lane is read off /environment, the platform row and the reader's tier; rebuildRoute.ts has its own suite.
jest.doMock(`../../models/sandbox/environment/useRebuildRoute`, () => ({
    useRebuildRoute: () => ({ route, pending, slug: ref(`demo`), hosted: ref(`sb1`) }),
}));
// allow(editor-module-mock): the live verdict reads the machines list off the network; here only the words it picks.
jest.doMock(`../capabilities/connect/hosts/useLiveApply`, () => ({ useLiveApply: () => ({ applies: liveOffered }) }));
// A newer release waiting for the same restart, undefined while there is none on offer.
const swap = ref<`update` | undefined>(undefined);
// allow(editor-module-mock): what is on offer is read off /info; which swap brings both is the contract's own suite (one-swap.test.ts).
jest.doMock(`../../models/sandbox/environment/useOneSwap`, () => ({ useOneSwap: () => ({ swap, version: ref(`1.54.0`) }) }));
// allow(editor-module-mock): the steps themselves have their own suites; here only which one the card draws.
jest.doMock(`../capabilities/connect/hosts/DeviceApplyStep.vue`, () => ({ default: defineComponent({ render: () => h(`div`, { "data-executor": `device` }) }) }));
// allow(editor-module-mock): an answer drawn as a link carries where it goes; the real one needs a router.
jest.doMock(`../../components/ChatDecisionButton.vue`, () => ({
    default: defineComponent({
        props: { to: { type: String, default: undefined } },
        setup: (props, { slots }) => () => (props.to === undefined ? h(`button`, { type: `button` }, slots[`default`]?.()) : h(`a`, { href: props.to }, slots[`default`]?.())),
    }),
}));

const { activeSandboxId } = await import("../../app/storage/activeSandbox");
const { provideHostedRebuildStep } = await import("../../models/sandbox/environment/hostedRebuildStep");
// The platform's build, as main.ts hands it in; it has its own suite (HostedRebuild.test.ts).
provideHostedRebuildStep(defineComponent({ render: () => h(`div`, { "data-executor": `hosted` }) }));
const { default: NeedEnvironmentBody } = await import("./NeedEnvironmentBody.vue");
// The sandbox the reader is in, whose Environment card the link opens.
activeSandboxId.value = `a1b2c3d4e5f6`;

const subject: EnvironmentNeed = { kind: `environment`, tool: `ffmpeg`, steps: `RUN apt-get install -y ffmpeg` };
let app: App | undefined;
const mount = (status: Need[`status`]): HTMLElement => {
    const need: Need = { id: `need-1`, conversationId: `c-1`, title: `Add ffmpeg to the sandbox image`, subject, status, createdAt: 1, updatedAt: 1 };
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(NeedEnvironmentBody, { need, subject }) });
    app.use(PrimeVue);
    app.use(VueQueryPlugin, { queryClient: new QueryClient({ defaultOptions: { queries: { enabled: false } } }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(el);
    return el;
};

afterEach(() => {
    route.value = `device`;
    pending.value = { content: `RUN true`, hash: `sha256:abc` };
    liveOffered.value = true;
    swap.value = undefined;
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

it(`asks for the yes while open, and offers no step yet`, () => {
    const el = mount(`open`);
    expect(el.textContent).toContain(`Approve`);
    expect(el.querySelector(`[data-executor]`)).toBeNull();
});

it(`takes the apply in place once approved, the step leading the steps already read`, () => {
    const el = mount(`working`);
    expect(el.textContent).toContain(`Approved. Apply it to start using ffmpeg.`);
    const step = el.querySelector(`[data-executor="device"]`);
    const code = [...el.querySelectorAll(`*`)].find((node) => node.textContent === `RUN apt-get install -y ffmpeg` && node.children.length === 0);
    expect(step).not.toBeNull();
    expect(step?.compareDocumentPosition(code!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(el.querySelector(`a`)).toBeNull();
});

it(`names the rebuild where the change cannot go in live, still pressed in place`, () => {
    liveOffered.value = false;
    const el = mount(`working`);
    expect(el.textContent).toContain(`Approved. ffmpeg arrives when the sandbox is rebuilt.`);
    expect(el.querySelector(`[data-executor="device"]`)).not.toBeNull();
});

it(`names the update where a newer release waits for the same restart`, () => {
    liveOffered.value = false;
    swap.value = `update`;
    const el = mount(`working`);
    expect(el.textContent).toContain(`Approved. ffmpeg arrives with the update to 1.54.0.`);
    expect(el.querySelector(`[data-executor="device"]`)).not.toBeNull();
});

it(`builds a hosted sandbox from the card too`, () => {
    route.value = `hosted`;
    const el = mount(`working`);
    expect(el.querySelector(`[data-executor="hosted"]`)).not.toBeNull();
});

it.each<RebuildRoute>([`compose`, `checkout`, `elsewhere`, `owner-only`])(`links a %s lane to the Environment card's step, saying so on the button`, (lane) => {
    route.value = lane;
    const el = mount(`working`);
    const link = el.querySelector(`a`);
    expect(link?.textContent).toBe(`Open Environment`);
    expect(link?.getAttribute(`href`)).toContain(`#sandbox-rebuild`);
    expect(el.querySelector(`[data-executor]`)).toBeNull();
});

it(`says nothing of a step once nothing waits, while the card has not yet heard it is met`, () => {
    route.value = undefined;
    pending.value = undefined;
    const el = mount(`working`);
    expect(el.textContent).not.toContain(`Approved.`);
    expect(el.querySelector(`a`)).toBeNull();
});
