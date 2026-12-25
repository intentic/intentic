import { FLY_VOLUME_GB_USD, FREE_TIER, HOSTED_TIER_IDS, HOSTED_TIERS, type HostedTier, hostedTier, isHostedTierId, tierDiskGrows } from "../hosted-tiers.js";

// The ladder judged by shape, so a rung added tomorrow is held to the same rules. What it guards is the one property a
// price list can lose silently: a rung whose worst month costs more than it charges.

// Every awake hour the rung allows, plus the disk, which always runs.
const monthlyCostUsd = (tier: HostedTier): number => tier.monthlyHours * tier.flyHourUsd + tier.volumeGb * FLY_VOLUME_GB_USD;
// The price less Stripe's card fee: 2.9% and 30 cents.
const netRevenueUsd = (tier: HostedTier): number => tier.priceUsd * (1 - 0.029) - 0.3;

test.each(HOSTED_TIERS.filter((tier) => tier.priceUsd > 0))("$id pays for itself with every allowed hour spent", (tier) => {
    // Not 0: a paid rung with no ceiling cannot be shown to pay for anything, and its cost would read as disk alone.
    expect(tier.monthlyHours).toBeGreaterThan(0);
    expect(monthlyCostUsd(tier)).toBeLessThanOrEqual(netRevenueUsd(tier));
});

test("the free rung is the first and only one, and its worst month stays the acquisition price it was chosen to be", () => {
    expect(HOSTED_TIERS.filter((tier) => tier.priceUsd === 0)).toEqual([FREE_TIER]);
    // Breaking through this is a business decision, not an accident.
    expect(monthlyCostUsd(FREE_TIER)).toBeLessThanOrEqual(3.5);
});

test("nothing a rung sells is smaller than the rung below it, and no two share a price", () => {
    for (const measure of ["priceUsd", "cpus", "memoryMb", "volumeGb", "monthlyHours", "flyHourUsd"] as const) {
        const values = HOSTED_TIERS.map((tier) => tier[measure]);
        expect({ measure, values }).toEqual({ measure, values: values.toSorted((a, b) => a - b) });
    }
    expect(new Set(HOSTED_TIERS.map((tier) => tier.priceUsd)).size).toBe(HOSTED_TIERS.length);
});

test("every id finds its rung, and one off the ladder is refused", () => {
    expect(HOSTED_TIER_IDS.map((id) => hostedTier(id))).toEqual([...HOSTED_TIERS]);
    expect(() => hostedTier("enterprise")).toThrow("no hosted tier named enterprise");
    expect([isHostedTierId("standard"), isHostedTierId("enterprise")]).toEqual([true, false]);
});

test("a volume never shrinks: only a move to more disk grows it", () => {
    expect(tierDiskGrows(hostedTier("free"), hostedTier("standard"))).toBe(true);
    expect(tierDiskGrows(hostedTier("max"), hostedTier("free"))).toBe(false);
    expect(tierDiskGrows(hostedTier("max"), hostedTier("max"))).toBe(false);
});
