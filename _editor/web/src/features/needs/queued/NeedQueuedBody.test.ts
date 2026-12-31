// A call the owner's guardrails queued: the card quotes it exactly as the agent made it, and its yes is the one press
// that lets the agent make that call, once. A payment's or a card purchase's yes is the owner's approval on the platform
// first, of exactly what the card shows.
import "@intentic/testing/dom";
import type { WalletApproval } from "@intentic/api-contract";
import type { Need, QueuedNeed } from "@intentic/sandbox-contract/schemas/needs";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { defineComponent, h, type PropType } from "vue";
import { provided } from "../../../testing/inSetup";
import type { WalletApprovalDoors } from "../../wallet/walletApproval";
import { buttonOf, needCards } from "../../../testing/needCard";

const { steps, answer, draw } = needCards();
jest.doMock(`../../../models/needs/useNeeds`, () => ({ useNeeds: () => ({ answer }) }));
const approve = jest.fn(async (_input: object): Promise<WalletApproval> => ({ approvalId: `appr_9`, expiresAt: `2026-12-21T12:10:00.000Z`, method: `session` }));
const doors = unstubbed<WalletApprovalDoors>(`doors`, {
    status: async () => unstubbed(`wallet`, { requirePasskey: false, approvers: [] }),
    cards: async () => ({ requirePasskey: false, approvers: [] }),
    approve,
});

const { activeSandboxId } = await import("../../../app/storage/activeSandbox");
const { WALLET_APPROVAL_DOORS } = await import("../../wallet/walletApproval");
const { default: NeedQueuedBody } = await import("./NeedQueuedBody.vue");

const queued = (call: QueuedNeed[`call`]): QueuedNeed => ({ kind: `queued`, call, useCase: `payments`, source: `cap`, because: `above the cap`, key: `q-1` });
const DELETE = queued({ gate: `device-command`, device: `ada-air`, program: `rm -rf build`, how: `command`, cwd: `/home/me/project`, in: `wsl:archlinux` });
const PAYMENT = queued({ gate: `payment`, amountUsd: `12.50`, payTo: `0x8f3cA2b19e`, host: `api.datafeed.dev`, network: `base`, method: `GET`, url: `https://api.datafeed.dev/v1/fx` });
const CARD = queued({
    gate: `card`,
    rail: `issuing`,
    merchantUrl: `https://shop.acme.dev/checkout?item=test-product`,
    merchantHost: `shop.acme.dev`,
    amount: `4.99`,
    amountMinor: 499,
    currency: `eur`,
    limit: `5.24`,
});
const card = (subject: QueuedNeed): HTMLElement => {
    activeSandboxId.value = `sbx_1`;
    return draw(NeedQueuedBody, subject, [provided(WALLET_APPROVAL_DOORS, doors)]);
};
// The body as NeedAnswer draws it, its no in the `decline` slot.
const WithDecline = defineComponent({
    props: { need: { type: Object as PropType<Need>, required: true }, subject: { type: Object as PropType<QueuedNeed>, required: true } },
    setup: (props) => () => h(NeedQueuedBody, props, { decline: () => h(`button`, { type: `button` }, `Decline`) }),
});
const textOf = (el: HTMLElement, selector: string): string | undefined => el.querySelector(selector)?.textContent?.replace(/\s+/g, ` `).trim();

// The owner's own case (2026-12-27): a long command held after outside content that reached the turn through two other
// conversations, which the card said in one sentence growing a clause per hop, beside three more sentences.
const RELAYED: QueuedNeed = {
    kind: `queued`,
    call: { gate: `device-command`, device: `jurek-intentic`, program: `cd /tmp/vaprobe && rm -rf h/log h/profile && ./go.sh fetch`, how: `command` },
    useCase: `devices.commands`,
    source: `outside`,
    because: `this turn took in outside content (a message from another conversation, \`mirror-ja45\`, which had taken in a message from another conversation, \`fawn-8r92\`, which had taken in shell-fetch)`,
    outsideFrom: [
        { kind: `conversation`, handle: `mirror-ja45` },
        { kind: `conversation`, handle: `fawn-8r92` },
        { kind: `source`, words: `shell-fetch` },
    ],
    key: `q-2`,
};

beforeEach(() => approve.mockClear());

it(`quotes the queued command whole with where it would run, and allows it without asking the platform`, async () => {
    const el = card(DELETE);
    for (const part of [`rm -rf build`, `archlinux`, `/home/me/project`]) {
        expect(el.textContent).toContain(part);
    }
    expect(steps).toEqual([]);
    buttonOf(el, `Allow once`)?.click();
    await waitFor(() => expect(steps).toEqual([{ kind: `approve` }]));
    expect(approve).not.toHaveBeenCalled();
});

it.each<[string, QueuedNeed, string, string, object]>([
    [
        `payment`,
        PAYMENT,
        `Pay $12.50 once`,
        `To 0x8f3cA2b19e`,
        { kind: `payment`, network: `eip155:8453`, payTo: `0x8f3cA2b19e`, amountUsd: `12.50`, host: `api.datafeed.dev` },
    ],
    [
        `card purchase`,
        CARD,
        `Approve 4.99 EUR once`,
        `shop.acme.dev`,
        { kind: `card`, rail: `issuing`, merchantHost: `shop.acme.dev`, amountMinor: 499, currency: `eur` },
    ],
])(`approves a %s on the platform first, exactly as the card shows it, and leaves it open when that is refused`, async (_name, need, label, shown, subject) => {
    const el = card(need);
    const press = buttonOf(el, label);
    expect(el.textContent).toContain(shown);
    approve.mockRejectedValueOnce(new Error(`unreachable`));
    press?.click();
    await waitFor(() => expect(el.textContent).toContain(`Could not reach the platform to approve this.`));
    expect(steps).toEqual([]);

    press?.click();
    await waitFor(() => expect(steps).toEqual([{ kind: `approve`, approvalId: `appr_9` }]));
    expect(approve).toHaveBeenLastCalledWith({ sandboxId: `sbx_1`, item: `need-1`, subject });
});

it(`says why a call waited after outside content in a few words, where it first came in and how many conversations carried it, and names the guardrail that held it`, () => {
    const el = card(RELAYED);
    expect(textOf(el, `[data-queued-because]`)).toBe(`Fetched in the shell, through 2 chats`);
    expect(textOf(el, `[data-queued-rule]`)).toBe(`Risky steps after outside content`);
    // The daemon's sentence and the paragraph on what a yes does are the hover card's to draw, not the card's to say.
    expect(el.textContent).not.toContain(`which had taken in`);
    expect(el.textContent).not.toContain(`decided afresh`);
    expect(el.querySelector(`[data-queued-explain]`)).toBeNull();
});

it(`closes on one row of answers, the no first and the yes last`, () => {
    activeSandboxId.value = `sbx_1`;
    const el = draw(WithDecline, RELAYED, [provided(WALLET_APPROVAL_DOORS, doors)]);
    const answers = [...(el.querySelector(`[data-queued-answers]`)?.querySelectorAll(`button`) ?? [])].map((button) => button.textContent?.trim());
    expect(answers).toEqual([`Decline`, `Allow once`]);
});

it(`keeps in sight what the gate said of the call, and a run as administrator, marked`, () => {
    const el = card({
        ...DELETE,
        call: { gate: `device-command`, device: `ada-pc`, program: `Remove-Item -Recurse C:\\build`, how: `command`, admin: true },
        explain: `Deletes C:\\build and everything under it for good.`,
    });
    expect(textOf(el, `[data-queued-explain]`)).toBe(`Deletes C:\\build and everything under it for good.`);
    const admin = el.querySelector(`[data-queued-fact="admin"]`);
    expect(admin?.textContent?.trim()).toBe(`As administrator`);
    expect(admin?.querySelector(`[data-icon="shield"]`)?.classList.contains(`text-warning`)).toBe(true);
});

it(`says a payment held over the cap in a few words, beside who it pays and on which network`, () => {
    const el = card(PAYMENT);
    expect(textOf(el, `[data-queued-because]`)).toBe(`Above your payment cap`);
    expect(textOf(el, `[data-queued-fact="network"]`)).toBe(`On base`);
});
