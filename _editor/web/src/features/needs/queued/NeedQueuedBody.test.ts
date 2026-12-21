// A call the owner's guardrails queued: the card quotes it exactly as the agent made it, says why it waited and which
// guardrail held it, and its yes is the one press that lets the agent make that call, once. A payment's yes names what
// it spends. Nothing is answered by drawing it.
import "@intentic/testing/dom";
import type { WalletApproval, WalletOwnerStatus } from "@intentic/api-contract";
import { waitFor } from "@intentic/testing/bun";
import type { Need, QueuedNeed } from "@intentic/sandbox-contract/schemas/needs";
import { createApp, defineComponent, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import type { WalletApprovalDoors } from "../../wallet/walletApproval";

const answer = { mutateAsync: jest.fn(async (_input: { id: string; answer: { kind: string; approvalId?: string } }): Promise<void> => undefined) };
jest.doMock(`../../../models/needs/useNeeds`, () => ({ useNeeds: () => ({ answer }) }));
// The need's answer runs its task, as the operations ledger would, keeping a refusal as the ledger would say it.
const failures: Error[] = [];
jest.doMock(`../needAnswer`, () => ({
    useNeedAnswer: () => ({
        busy: ref(false),
        notice: ref(undefined),
        answer: async (options: { task: () => Promise<void> }): Promise<{ state: `done` | `failed` }> => {
            try {
                await options.task();
                return { state: `done` };
            } catch (caught) {
                failures.push(caught instanceof Error ? caught : new Error(String(caught)));
                return { state: `failed` };
            }
        },
    }),
}));
// A payment's yes is the owner's approval on the platform first (features/wallet/walletApproval.ts): a fake platform,
// handed through the card's seam (WALLET_APPROVAL_DOORS), here. This wallet asks no passkey.
const approve = jest.fn(async (_input: object): Promise<WalletApproval> => ({ approvalId: `appr_9`, expiresAt: `2026-12-21T12:10:00.000Z`, method: `session` }));
const WALLET: WalletOwnerStatus = {
    network: `eip155:8453`,
    address: `0x1111111111111111111111111111111111111111`,
    perPaymentMaxUsd: `20.00`,
    dailyCapUsd: `50.00`,
    unaskedMaxUsd: `1.00`,
    allowHosts: [],
    denyHosts: [],
    requirePasskey: false,
    spentTodayUsd: `0.00`,
    balanceUsd: `30.00`,
    approvers: [],
};
const doors: WalletApprovalDoors = {
    status: async () => WALLET,
    cards: async () => ({ requirePasskey: false, approvers: [] }),
    approve,
    cosign: async () => {
        throw new Error(`this wallet asks no passkey`);
    },
    rpId: () => `app.intentic.test`,
};
// The call as text, with the grammar it is coloured in: highlighting is the code view's own suite.
jest.doMock(`@intentic/ui`, () => ({
    Code: defineComponent({ props: { code: { type: String, required: true }, lang: String }, setup: (props) => () => h(`pre`, { "data-lang": props.lang ?? `plain` }, props.code) }),
    Notice: defineComponent({ setup: () => () => h(`div`) }),
}));
jest.doMock(`../../../components/ChatDecisionButton.vue`, () => ({
    default: defineComponent({
        props: { disabled: Boolean },
        emits: [`click`],
        setup: (props, { slots, emit }) => () => h(`button`, { type: `button`, disabled: props.disabled, onClick: () => emit(`click`) }, slots[`default`]?.()),
    }),
}));

const { activeSandboxScope, SANDBOX_SCOPE } = await import("../../../client/sandbox/scope/useSandboxScope");
const { WALLET_APPROVAL_DOORS } = await import("../../wallet/walletApproval");
const { default: NeedQueuedBody } = await import("./NeedQueuedBody.vue");

const DELETE = {
    kind: `queued`,
    call: { gate: `device-command`, device: `ada-air`, program: `rm -rf ~/Library/Caches/ms-playwright`, how: `command` },
    useCase: `devices.commands`,
    item: `mac-ada-air`,
    source: `outside`,
    because: `this turn took in outside content (a fetched web page)`,
    explain: `Deletes the browsers Playwright downloaded on ada-air.`,
    key: `q-3f9a1c7e`,
} satisfies QueuedNeed;
const PAYMENT: QueuedNeed = {
    kind: `queued`,
    call: { gate: `payment`, amountUsd: `12.50`, payTo: `0x8f3cA2b19e`, host: `api.datafeed.dev`, network: `base`, method: `GET`, url: `https://api.datafeed.dev/v1/fx` },
    useCase: `payments`,
    source: `cap`,
    because: `$12.50 is above the owner's cap for payments made unasked`,
    key: `q-pay`,
};
const CARD: QueuedNeed = {
    kind: `queued`,
    call: {
        gate: `card`,
        rail: `issuing`,
        merchantUrl: `https://shop.acme.dev/checkout?item=test-product`,
        merchantHost: `shop.acme.dev`,
        amount: `4.99`,
        amountMinor: 499,
        currency: `eur`,
        limit: `5.24`,
    },
    useCase: `payments`,
    source: `cap`,
    because: `the owner's guardrails queue every payment`,
    key: `q-card`,
};
const NEED: Need = { id: `need-q1`, conversationId: `c-1`, title: `Run this on ada-air?`, subject: DELETE, status: `open`, createdAt: 1, updatedAt: 1 };

const mount = (subject: QueuedNeed, status: Need[`status`] = `open`) => {
    const el = document.createElement(`div`);
    document.body.append(el);
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] });
    const app = createApp({ render: () => h(NeedQueuedBody, { need: { ...NEED, subject, status }, subject }) });
    app.use(router);
    app.provide(SANDBOX_SCOPE, { ...activeSandboxScope, id: ref(`sbx_1`) });
    app.provide(WALLET_APPROVAL_DOORS, doors);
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
    approve.mockClear();
    failures.length = 0;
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
    const { el, done } = mount({ ...DELETE, call: { ...DELETE.call, program: `rm -rf build`, cwd: `/home/me/project`, in: `wsl:archlinux` } });
    expect(el.querySelector(`[data-command-environment]`)?.textContent).toBe(`In the WSL distro archlinux`);
    expect(el.querySelector(`[data-command-folder]`)?.textContent?.trim()).toBe(`In the folder /home/me/project`);
    expect(el.querySelector(`[data-command-folder] code`)?.textContent).toBe(`/home/me/project`);
    done();
});

it("words each environment the computer takes, shows any other as the call gave it, and says nothing where the call named neither", () => {
    const environment = (named: string): string | undefined => {
        const { el, done } = mount({ ...DELETE, call: { gate: `device-command`, device: `rog`, program: `rm -rf build`, how: `command`, in: named } });
        const said = el.querySelector(`[data-command-environment]`)?.textContent ?? undefined;
        done();
        return said;
    };
    expect(environment(`wsl`)).toBe(`In WSL's default distro`);
    expect(environment(`windows`)).toBe(`On the Windows side, outside WSL`);
    expect(environment(`docker`)).toBe(`In docker`);
    const { el, done } = mount(DELETE);
    expect(el.querySelector(`[data-command-environment]`)).toBeNull();
    expect(el.querySelector(`[data-command-folder]`)).toBeNull();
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

it("approves a payment on the platform first, exactly as the card shows it, and carries the approval with the yes", async () => {
    const { el, done } = mount(PAYMENT);
    el.querySelector<HTMLButtonElement>(`button`)?.click();
    await waitFor(() => expect(answer.mutateAsync).toHaveBeenCalledTimes(1));

    expect(approve.mock.calls).toEqual([
        [
            {
                sandboxId: `sbx_1`,
                item: `need-q1`,
                subject: { kind: `payment`, network: `eip155:8453`, payTo: `0x8f3cA2b19e`, amountUsd: `12.50`, host: `api.datafeed.dev` },
            },
        ],
    ]);
    expect(answer.mutateAsync.mock.calls).toEqual([[{ id: `need-q1`, answer: { kind: `approve`, approvalId: `appr_9` } }]]);
    done();
});

it("leaves a payment open, saying why, when the platform refuses its approval", async () => {
    approve.mockRejectedValueOnce(new Error(`unreachable`));
    const { el, done } = mount(PAYMENT);
    el.querySelector<HTMLButtonElement>(`button`)?.click();
    await waitFor(() => expect(failures).not.toHaveLength(0));

    expect(answer.mutateAsync).not.toHaveBeenCalled();
    expect(failures.map((failure) => failure.message)).toEqual([`Could not reach the platform to approve this.`]);
    done();
});

it("asks the platform nothing for a call that is not a payment", async () => {
    const { el, done } = mount(DELETE);
    el.querySelector<HTMLButtonElement>(`button`)?.click();
    await waitFor(() => expect(answer.mutateAsync).toHaveBeenCalledTimes(1));

    expect(approve).not.toHaveBeenCalled();
    expect(answer.mutateAsync.mock.calls).toEqual([[{ id: `need-q1`, answer: { kind: `approve` } }]]);
    done();
});

it("shows a card purchase's shop whole and its card, quotes the page, and puts the amount on its yes", () => {
    const { el, buttons, done } = mount(CARD);
    expect([...el.querySelectorAll(`[data-card-facts] > *`)].map((part) => part.textContent?.trim())).toEqual([
        `Merchant`,
        `shop.acme.dev`,
        `Card limit`,
        `5.24 EUR, buffer included`,
        `Card`,
        `Virtual card for this purchase`,
    ]);
    expect(el.querySelector(`pre[data-lang="plain"]`)?.textContent).toBe(`https://shop.acme.dev/checkout?item=test-product`);
    expect(buttons()).toEqual([`Approve 4.99 EUR once`]);
    done();
});

it("approves a card purchase on the platform first, exactly as the card shows it, and releases it with the approval", async () => {
    const { el, done } = mount(CARD);
    el.querySelector<HTMLButtonElement>(`button`)?.click();
    await waitFor(() => expect(answer.mutateAsync).toHaveBeenCalledTimes(1));

    expect(approve.mock.calls).toEqual([
        [{ sandboxId: `sbx_1`, item: `need-q1`, subject: { kind: `card`, rail: `issuing`, merchantHost: `shop.acme.dev`, amountMinor: 499, currency: `eur` } }],
    ]);
    expect(answer.mutateAsync.mock.calls).toEqual([[{ id: `need-q1`, answer: { kind: `approve`, approvalId: `appr_9` } }]]);
    done();
});

it("leaves a card purchase open, saying why, when its approval is refused", async () => {
    approve.mockRejectedValueOnce(new Error(`unreachable`));
    const { el, done } = mount(CARD);
    el.querySelector<HTMLButtonElement>(`button`)?.click();
    await waitFor(() => expect(failures).not.toHaveLength(0));

    expect(answer.mutateAsync).not.toHaveBeenCalled();
    expect(failures.map((failure) => failure.message)).toEqual([`Could not reach the platform to approve this.`]);
    done();
});
