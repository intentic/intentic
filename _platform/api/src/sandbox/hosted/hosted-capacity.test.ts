import type { Config } from "../../config.js";
import { forgetProviderCapacity, hostedCapacity, noteProviderAtCapacity } from "./hosted-capacity.js";

// Whether a machine is left to give, checked before anything is spent, so a full provider never surfaces as a raw
// gateway error.

const IMAGE = `ghcr.io/intentic/sandbox:stable`;

const config = (maxMachines: number): Config => ({ hosted: { maxMachines, image: IMAGE } }) as unknown as Config;

// pool is asked twice: once for the whole pool, once (with a `where`) for claimable stock, and the stub matches.
const fakePrisma = (fleet: { machines?: number; pooled?: number; building?: number; ready?: number } = {}) => {
    const { machines = 0, pooled = 0, building = 0, ready = 0 } = fleet;
    return {
        hostedMachine: { count: async () => machines },
        hostedPoolMachine: { count: async (args?: { where?: object }) => (args?.where === undefined ? pooled : ready) },
        hostedBuild: { count: async () => building },
    } as never;
};

beforeEach(() => {
    forgetProviderCapacity();
});

describe(`hostedCapacity`, () => {
    it.each([
        // Machines, stock and builders alike count against the ceiling.
        [
            { machines: 90, pooled: 4, building: 2 },
            { used: 96, headroom: 4, full: false },
        ],
        [{ machines: 100 }, { used: 100, headroom: 0, warm: 0, full: true, reason: `cap` }],
        // Warm stock is served even at the ceiling; headroom stays 0, since new building would take an arrival's own slot.
        [
            { machines: 98, pooled: 2, ready: 2 },
            { used: 100, headroom: 0, warm: 2, full: false },
        ],
    ])(`measures %j against a ceiling of a hundred`, async (fleet, expected) => {
        expect(await hostedCapacity(fakePrisma(fleet), config(100), `iad`)).toMatchObject(expected);
    });

    // Fly publishes no status code for an out-of-capacity refusal, so its own wording is the only diagnosis there is.
    it(`believes a refusal, in the provider's words, only in the region it came from and only for a few minutes`, async () => {
        const at = Date.UTC(2026, 0, 1, 12, 0, 0);
        const refusal = { region: `arn`, detail: `insufficient capacity to create volume` };
        noteProviderAtCapacity(refusal.region, refusal.detail, at);
        const read = (region: string | undefined, minutes: number) =>
            hostedCapacity(fakePrisma({ machines: 12 }), config(0), region, at + minutes * 60_000);
        const refused = { full: true, reason: `provider`, refusals: [refusal] };
        expect(await read(`arn`, 1)).toMatchObject(refused);
        // Asked about no region in particular, any region's refusal counts.
        expect(await read(undefined, 1)).toMatchObject(refused);
        expect(await read(`iad`, 1)).toMatchObject({ full: false, refusals: [] });
        // Past the window, belief lapses on its own, without anybody deploying anything.
        expect(await read(`arn`, 6)).toMatchObject({ full: false });
    });
});
