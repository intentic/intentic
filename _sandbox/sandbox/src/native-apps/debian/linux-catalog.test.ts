import { AppFitSchema, AppListingSchema } from "@intentic/sandbox-contract/schemas/native-apps";
import { SANDBOX_CHECKS } from "./checked.js";
import { LINUX_CATALOG, listingOf } from "./linux-catalog.js";

// One bad row here fails the whole Apps view's answer, so every row is read as the contract reads it.
test("every listing and every sandbox check is one the contract accepts, each id once", () => {
    const ids = LINUX_CATALOG.map((app) => app.id);
    expect(new Set(ids).size).toBe(ids.length);
    const refused = LINUX_CATALOG.flatMap((app) => {
        const installable = app.builds.includes("linux") && (app.packages.debian ?? app.packages.flatpak) !== undefined;
        return installable && AppListingSchema.safeParse(listingOf(app)).success ? [] : [app.id];
    });
    expect(refused).toEqual([]);
    const refusedChecks = Object.entries(SANDBOX_CHECKS).flatMap(([id, { verdict, note, facts, at, shots }]) => {
        const fit = { listing: id, place: "sandbox", source: "debian", build: "linux", how: "Debian package", verdict, note, facts, checked: { at, on: "Debian trixie" }, shots };
        return ids.includes(id) && AppFitSchema.safeParse(fit).success ? [] : [id];
    });
    expect(refusedChecks).toEqual([]);
});
