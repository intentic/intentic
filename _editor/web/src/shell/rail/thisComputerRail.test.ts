import "@intentic/testing/dom";
import type { User } from "@intentic/api-contract";
import { waitFor } from "@intentic/testing/bun";
import { effectScope, nextTick, ref } from "vue";
import type { DesktopPresence } from "../../app/environments/presence/desktopPresence";
import { SANDBOX_LIST_KEY } from "../../client/sandbox/useSandbox";
import { queryClient } from "../../lib/queryPersistence";
import { sandboxOrder } from "../../models/home/sandboxOrder";
import { sandboxSummary } from "../../testing/sandboxSummary";
import { startThisComputerRail } from "./thisComputerRail";

// WHAT THE WORKSPACE TELLS THE DESKTOP APP FOR THIS COMPUTER'S RAIL, with no rail of its own mounted: a rail unrolled onto
// every sandbox draws neither the logo nor Intentic OS's bar, which told it until 2026-12-21, so an order dragged there was
// told by nobody.

const rosters: { ids: string[]; email: string | undefined }[] = [];
const presences: (readonly DesktopPresence[])[] = [];
const user = ref<User | null>(null);
const through: Parameters<typeof startThisComputerRail>[0] = {
    user,
    roster: (rows, account) => void rosters.push({ ids: rows.map((row) => row.id), email: account?.email }),
    presence: (rows) => void presences.push(rows),
};

const APP = { version: `1.0.0`, installId: `id`, update: null };
const ADA: User = { id: `u1`, email: `ada@example.com`, name: `Ada`, image: null };
const box = (id: string) => sandboxSummary({ id, lastSeenAt: `2026-12-21T08:00:00Z`, sleep: { heardAt: `2026-12-21T09:00:00Z`, wakeable: true } });

let stop = (): void => undefined;
const start = (app: object | undefined): void => {
    Object.assign(window, { __INTENTIC_DESKTOP__: app });
    queryClient.setQueryData(SANDBOX_LIST_KEY, [box(`a`), box(`b`)]);
    const scope = effectScope(true);
    scope.run(() => startThisComputerRail(through));
    stop = () => scope.stop();
};
afterEach(() => {
    stop();
    queryClient.clear();
    sandboxOrder.value = [];
    user.value = null;
    rosters.length = 0;
    presences.length = 0;
    Object.assign(window, { __INTENTIC_DESKTOP__: undefined });
});

it(`tells the app who the rail lists once somebody is known, and again when they are arranged`, async () => {
    start(APP);
    // Nobody known yet is no sign-out, which would empty the app's record at every launch.
    expect(rosters).toEqual([]);

    user.value = ADA;
    await nextTick();
    expect(rosters).toEqual([{ ids: [`a`, `b`], email: ADA.email }]);

    sandboxOrder.value = [`b`, `a`];
    await nextTick();
    expect(rosters.at(-1)).toEqual({ ids: [`b`, `a`], email: ADA.email });
});

it(`tells how they stand only to an app that carries it`, async () => {
    user.value = ADA;
    start(APP);
    await nextTick();
    expect(presences).toEqual([]);
    stop();

    start({ ...APP, presence: true });
    await waitFor(() => expect(presences.at(-1)?.map((row) => [row.id, row.presence])).toEqual([[`a`, `asleep`], [`b`, `asleep`]]));
});

it(`tells nothing from a browser`, async () => {
    user.value = ADA;
    start(undefined);
    await nextTick();
    expect({ rosters, presences }).toEqual({ rosters: [], presences: [] });
});
