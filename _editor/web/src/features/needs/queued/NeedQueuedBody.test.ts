// A call the owner's guardrails queued: the card quotes it exactly as the agent made it, says why it waited and which
// guardrail held it, and its yes is the one press that lets the agent make that call, once. A payment's yes names what
// it spends. Nothing is answered by drawing it.
import "@intentic/testing/dom";
import type { Need, QueuedNeed } from "@intentic/sandbox-contract/schemas/needs";
import { createApp, defineComponent, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";

const answer = { mutateAsync: jest.fn(async (_input: { id: string; answer: { kind: string } }): Promise<void> => undefined) };
jest.mock(`../../../models/needs/useNeeds`, () => ({ useNeeds: () => ({ answer }) }));
// The need's answer runs its task, as the operations ledger would.
jest.mock(`../needAnswer`, () => ({
    useNeedAnswer: () => ({
        busy: ref(false),
        notice: ref(undefined),
        answer: async (options: { task: () => Promise<void> }): Promise<{ state: `done` }> => {
            await options.task();
            return { state: `done` };
        },
    }),
}));
// The call as text, with the grammar it is coloured in: highlighting is the code view's own suite.
jest.mock(`@intentic/ui`, () => ({
    Code: defineComponent({ props: { code: { type: String, required: true }, lang: String }, setup: (props) => () => h(`pre`, { "data-lang": props.lang ?? `plain` }, props.code) }),
    Notice: defineComponent({ setup: () => () => h(`div`) }),
}));
jest.mock(`../../../components/ChatDecisionButton.vue`, () => ({
    default: defineComponent({
        props: { disabled: Boolean },
        emits: [`click`],
        setup: (props, { slots, emit }) => () => h(`button`, { type: `button`, disabled: props.disabled, onClick: () => emit(`click`) }, slots[`default`]?.()),
    }),
}));

const { default: NeedQueuedBody } = await import("./NeedQueuedBody.vue");

const DELETE: QueuedNeed = {
    kind: `queued`,
    call: { gate: `device-command`, device: `ada-air`, program: `rm -rf ~/Library/Caches/ms-playwright`, how: `command` },
    useCase: `devices.commands`,
    item: `mac-ada-air`,
    source: `outside`,
    because: `this turn took in outside content (a fetched web page)`,
    explain: `Deletes the browsers Playwright downloaded on ada-air.`,
    key: `q-3f9a1c7e`,
};
const PAYMENT: QueuedNeed = {
    kind: `queued`,
    call: { gate: `payment`, amountUsd: `12.50`, payTo: `0x8f3cA2b19e`, host: `api.datafeed.dev`, network: `base`, method: `GET`, url: `https://api.datafeed.dev/v1/fx` },
    useCase: `payments`,
    source: `cap`,
    because: `$12.50 is above the owner's cap for payments made unasked`,
    key: `q-pay`,
};
const NEED: Need = { id: `need-q1`, conversationId: `c-1`, title: `Run this on ada-air?`, subject: DELETE, status: `open`, createdAt: 1, updatedAt: 1 };

const mount = (subject: QueuedNeed, status: Need[`status`] = `open`) => {
    const el = document.createElement(`div`);
    document.body.append(el);
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] });
    const app = createApp({ render: () => h(NeedQueuedBody, { need: { ...NEED, subject, status }, subject }) });
    app.use(router);
    app.mount(el);
    return {
        el,
        buttons: (): string[] => [...el.querySelectorAll(`button`)].map((button) => button.textContent?.trim() ?? ``),
        done: (): void => {
            app.unmount();
            el.remove();
        },
    };
};

beforeEach(() => {
    answer.mutateAsync.mockClear();
});

it("quotes the queued command whole, says why it waited and which guardrail held it, and allows it once with one press", async () => {
    const { el, buttons, done } = mount(DELETE);
    expect(el.querySelector(`pre[data-lang="bash"]`)?.textContent).toBe(`rm -rf ~/Library/Caches/ms-playwright`);
    expect(el.querySelector(`[data-queued-because]`)?.textContent?.trim()).toBe(`It waited because this turn took in outside content (a fetched web page).`);
    expect(el.querySelector(`[data-queued-explain]`)?.textContent).toBe(`Deletes the browsers Playwright downloaded on ada-air.`);
    // After outside content the risky steps' row answered, whichever use case the call is.
    expect(el.querySelector(`[data-queued-rule] a`)?.textContent).toBe(`Risky steps after outside content`);
    expect(el.textContent).not.toContain(`mac-ada-air`);
    expect(answer.mutateAsync).not.toHaveBeenCalled();
    expect(buttons()).toEqual([`Allow once`]);
    el.querySelector(`button`)?.click();
    await nextTick();
    await Promise.resolve();
    expect(answer.mutateAsync).toHaveBeenCalledWith({ id: `need-q1`, answer: { kind: `approve` } });
    done();
});

it("says which environment and folder a command would run in, since its yes is kept for exactly those", () => {
    const { el, done } = mount({ ...DELETE, call: { ...DELETE.call, gate: `device-command`, program: `rm -rf build`, cwd: `/home/me/project`, in: `wsl:archlinux` } });
    expect(el.querySelector(`[data-queued-environment]`)?.textContent).toBe(`In the WSL distro archlinux`);
    expect(el.querySelector(`[data-queued-folder]`)?.textContent?.trim()).toBe(`In the folder /home/me/project`);
    expect(el.querySelector(`[data-queued-folder] code`)?.textContent).toBe(`/home/me/project`);
    done();
});

it("words each environment the computer takes, shows any other as the call gave it, and says nothing where the call named neither", () => {
    const environment = (named: string): string | undefined => {
        const { el, done } = mount({ ...DELETE, call: { gate: `device-command`, device: `rog`, program: `rm -rf build`, how: `command`, in: named } });
        const said = el.querySelector(`[data-queued-environment]`)?.textContent ?? undefined;
        done();
        return said;
    };
    expect(environment(`wsl`)).toBe(`In WSL's default distro`);
    expect(environment(`windows`)).toBe(`On the Windows side, outside WSL`);
    expect(environment(`docker`)).toBe(`In docker`);
    const { el, done } = mount(DELETE);
    expect(el.querySelector(`[data-queued-environment]`)).toBeNull();
    expect(el.querySelector(`[data-queued-folder]`)).toBeNull();
    done();
});

it("names a payment's amount and payee, shows its request as plain text and puts the amount on its yes", () => {
    const { el, buttons, done } = mount(PAYMENT);
    expect(el.querySelector(`[data-queued-fact]`)?.textContent).toBe(`$12.50 to 0x8f3cA2b19e, on base`);
    expect(el.querySelector(`pre[data-lang="plain"]`)?.textContent).toBe(`GET https://api.datafeed.dev/v1/fx`);
    expect(el.querySelector(`[data-queued-rule] a`)?.textContent).toBe(`A payment`);
    expect(buttons()).toEqual([`Pay $12.50 once`]);
    done();
});

it("offers no answer once it is settled", () => {
    const { buttons, done } = mount(DELETE, `met`);
    expect(buttons()).toEqual([]);
    done();
});
