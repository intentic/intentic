// A call the owner's guardrails queued: the card quotes it exactly as the agent made it, and its yes is the one press
// that lets the agent make that call, once. A payment's or a card purchase's yes is the owner's approval on the platform
// first, of exactly what the card shows.
import "@intentic/testing/dom";
import type { WalletApproval } from "@intentic/api-contract";
import type { QueuedNeed } from "@intentic/sandbox-contract/schemas/needs";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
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
        `$12.50 to 0x8f3cA2b19e, on base`,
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
