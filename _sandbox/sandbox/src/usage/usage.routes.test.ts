import { usageContract } from "@intentic/sandbox-contract/contracts/usage.contract";
import { unstubbed } from "@intentic/testing";
import { pino } from "pino";
import type { UsageRoutesDeps } from "./usage.routes.js";
import { createUsageRoutes } from "./usage.routes.js";
import { routesClient } from "../harness/route-client.testing.js";

// The eligibility probe reads the same endpoint the headroom sweep does, so it asks that service whether the provider
// is holding this account off, and arms the same park from its own refusal.
const sharedGate = (parked: Set<string> = new Set()) =>
    unstubbed<UsageRoutesDeps["headroom"]>("headroom", {
        parked: async (account) => parked.has(account),
        park: async (_provider, account) => {
            parked.add(account);
        },
        record: async () => {},
    });

// 2026-12-17: after a plan upgrade, the models refusals had taken off it stayed hidden for days whatever a press found.
test("a pressed re-measure lets go what refusals took off a plan, then a switched-off account it read; an arriving screen does neither", async () => {
    const steps: string[] = [];
    const client = routesClient(
        usageContract,
        createUsageRoutes(
            unstubbed<UsageRoutesDeps>("usage deps", {
                headroom: unstubbed("headroom", {
                    refresh: async (options) => void steps.push(options?.watched === true ? "measured, watched" : "measured"),
                    held: () => [],
                }),
                providerRefusals: unstubbed("providerRefusals", {
                    forgetOffPlan: async () => {
                        steps.push("models let go");
                        return ["kimi:kimi-k3"];
                    },
                    onFile: async () => ({}),
                    drop: async () => false,
                }),
                cliProxy: unstubbed("cliProxy", {
                    forgetRefusedModels: async () => {
                        steps.push("credentials let go");
                        throw new Error("translator store unwritable");
                    },
                }),
                // A read of an account switched off lands at once, so a press that measured lifts its mark (claude-seats.ts).
                claudeStore: unstubbed("claudeStore", { list: async () => [{ id: "a", label: "a", connectedAt: 0 }] }),
                accountUsage: unstubbed("accountUsage", { read: async () => ({ a: { measuredAt: Number.POSITIVE_INFINITY, groups: [] } }) }),
                claudeSeats: unstubbed("claudeSeats", {
                    read: async () => ({ a: { at: 1, reason: "switched off" } }),
                    clear: async (id) => void steps.push(`${id} offered again`),
                }),
                logger: pino({ level: "silent" }),
            }),
        ),
    );

    await client.refreshPlanLimits({ force: false });
    expect(steps).toEqual(["measured"]);
    // A store that cannot let go costs only its own models: the press still lets the other go, and still measures.
    await client.refreshPlanLimits({ force: true });
    expect(steps).toEqual(["measured", "models let go", "credentials let go", "measured, watched", "a offered again"]);
});

test("usage.limitReset answers for an account the store has no credential for, rather than failing the strip that asked", async () => {
    const asked: string[] = [];
    const client = routesClient(
        usageContract,
        createUsageRoutes(
            unstubbed<UsageRoutesDeps>("usage deps", {
                headroom: sharedGate(),
                claudeStore: unstubbed("claudeStore", {
                    read: async (id) => {
                        asked.push(id);
                        return undefined;
                    },
                }),
            }),
        ),
    );

    expect(await client.limitReset({ account: "nobody" })).toEqual({ available: false });
    // A claim with no credential returns an actionable error instead of posting anything.
    expect(await client.claimLimitReset({ account: "nobody" })).toMatchObject({ result: "error", detail: expect.stringContaining("Reconnect") });
    expect(asked).toEqual(["nobody", "nobody"]);
});

test("a rate-limited eligibility probe fails over the wire, and the ask after it is held off rather than sent", async () => {
    const fetcher = jest
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(new Response("{}", { status: 429 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ juniper_tide: { eligible: true, available: true, arm: "reset" } })));
    try {
        const client = routesClient(
            usageContract,
            createUsageRoutes(
                unstubbed<UsageRoutesDeps>("usage deps", {
                    headroom: sharedGate(),
                    claudeStore: unstubbed("claudeStore", {
                        read: async () => ({ id: "a", accessToken: "test-token", connectedAt: 1 }),
                    }),
                }),
            ),
        );
        // Failed rather than cached as "no grant": a 429 says nothing about whether this account has one.
        await expect(client.limitReset({ account: "a" })).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
        // That 429 armed the park this endpoint's readers share, so the next strip to appear costs no read at all.
        // Uncached failures are how this probe is meant to recover; without the park they are also how it spends the
        // budget the headroom number depends on.
        await expect(client.limitReset({ account: "a" })).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
        expect(fetcher).toHaveBeenCalledTimes(1);
    } finally {
        fetcher.mockRestore();
    }
});
