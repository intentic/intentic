// A runner view's socket: the view's own query (its one-shot ticket) with the view's parameters added, on this sandbox's
// base as ws(s); nothing asked while there is nowhere to dial.
import "@intentic/testing/dom";
import type { RunnerOpenViewInput } from "@intentic/sandbox-contract/schemas/runner-views";
import { runnerSocketUrl } from "./runnerViews";

const VIEW = { runner: `rog`, path: `/system/runner-view/rog/system/desktop-view`, query: `ticket=abc&window=0x1a` };
const DESKTOP = { conversationId: `c`, kind: `desktop-view` } as const;

it.each([
    [`https://sbx.example.test`, `wss://sbx.example.test`],
    [`http://127.0.0.1:28123`, `ws://127.0.0.1:28123`],
])(`opens the socket on this sandbox's base %s, the view's parameters beside its ticket and an absent one left out`, async (base, dialled) => {
    const openView = jest.fn(async (_input: RunnerOpenViewInput) => VIEW);
    expect(await runnerSocketUrl(DESKTOP, { media: `1`, away: undefined }, { base: () => base, openView })).toBe(
        `${dialled}/system/runner-view/rog/system/desktop-view?ticket=abc&window=0x1a&media=1`,
    );
    expect(openView.mock.calls).toEqual([[DESKTOP]]);
});

it(`spends no ticket while there is nowhere to dial`, async () => {
    const openView = jest.fn(async (_input: RunnerOpenViewInput) => VIEW);
    expect(await runnerSocketUrl(DESKTOP, {}, { base: () => undefined, openView })).toBeUndefined();
    expect(openView).toHaveBeenCalledTimes(0);
});
