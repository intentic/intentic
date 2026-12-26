import "@intentic/testing/dom";
import type { SandboxSummary } from "@intentic/api-contract";
import { sandboxSummary } from "../testing/sandboxSummary";
import { createMemoryHistory, createRouter, type RouteLocationNormalized } from "vue-router";
import { hostedEntry } from "./hostedEntry";

// The session and the account's list, answered per case.
const resolveUser = jest.fn();
jest.doMock(`./sessionGuard`, () => ({ resolveUser: (to: unknown) => resolveUser(to) }));
const list = jest.fn<() => Promise<readonly SandboxSummary[]>>();
jest.doMock(`../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ list }) }));
// The screen this window last left a sandbox on, which the guard opens it back onto.
jest.doMock(`../models/sandbox/sandboxScreen`, () => ({ sandboxEntryPath: (sandboxId: string) => `/s/${sandboxId}/chat/c1` }));

// The cloud entry every "Start in your browser" on intentic.dev links to: it opens the reader's own cloud sandbox when
// they have one, finishes one left unfinished, and otherwise asks Home for a new one on a machine of ours. A returning
// visitor used to be offered a sandbox they could not have instead of the one they had.

const cloud = (over: Partial<SandboxSummary> & Pick<SandboxSummary, `id`>): SandboxSummary =>
    sandboxSummary({ tier: `owner`, hosted: { region: `iad`, warm: true }, lastSeenAt: `2026-11-20T10:00:00Z`, ...over });
const HOME_ASK = { path: `/home`, query: { add: `sandbox`, machine: `hosted` } };

describe(`the cloud entry's guard`, () => {
    const table = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] });
    // What a guard is handed: the location a real navigation to the address settles on.
    const at = async (fullPath: string): Promise<RouteLocationNormalized> => {
        await table.push(fullPath);
        return table.currentRoute.value;
    };

    it(`sends a signed-out visitor to sign in, coming back to the entry itself`, async () => {
        const toLogin = { path: `/login`, query: { returnTo: `/start/hosted?profile=default` } };
        resolveUser.mockResolvedValueOnce({ redirect: toLogin, signedOut: true });
        expect(await hostedEntry(await at(`/start/hosted?profile=default`))).toEqual(toLogin);
        expect(list).not.toHaveBeenCalled();
    });

    const LATER = `2026-11-21T10:00:00Z`;
    it.each<[string, readonly SandboxSummary[], Awaited<ReturnType<typeof hostedEntry>>]>([
        [`/start/hosted`, [], HOME_ASK],
        [
            `/start/hosted`,
            [sandboxSummary({ id: `laptop`, tier: `owner`, lastSeenAt: LATER }), cloud({ id: `theirs`, tier: `maintainer` })],
            HOME_ASK,
        ],
        // The one they were in last, over one left unfinished and one whose container was removed.
        [
            `/start/hosted`,
            [
                cloud({ id: `half`, lastSeenAt: null }),
                cloud({ id: `older` }),
                cloud({ id: `newer`, lastSeenAt: LATER }),
                cloud({ id: `gone`, removedAt: LATER, lastSeenAt: `2026-11-22T10:00:00Z` }),
            ],
            `/s/newer/chat/c1`,
        ],
        [`/start/hosted`, [cloud({ id: `half`, lastSeenAt: null })], { path: `/home`, query: { add: `sandbox`, finish: `half`, machine: `hosted` } }],
        // Pricing, and checkout coming back from a sale, name the tier: a purchase must never fall back to the free machine.
        [
            `/start/hosted?tier=standard&plan=welcome`,
            [cloud({ id: `free-one` })],
            { path: `/home`, query: { ...HOME_ASK.query, tier: `standard`, plan: `welcome` } },
        ],
    ])(`lands %s with %j on %j`, async (address, rows, landing) => {
        resolveUser.mockResolvedValue({ user: { id: `u1` } });
        list.mockResolvedValueOnce(rows);
        expect(await hostedEntry(await at(address))).toEqual(landing);
    });

    it(`lands on Home's ask when the account's list cannot be had`, async () => {
        resolveUser.mockResolvedValue({ user: { id: `u1` } });
        list.mockRejectedValueOnce(new Error(`platform down`));
        expect(await hostedEntry(await at(`/start/hosted`))).toEqual(HOME_ASK);
    });
});
