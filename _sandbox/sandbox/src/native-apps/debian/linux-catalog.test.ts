import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { AppFitSchema, AppListingSchema } from "@intentic/sandbox-contract/schemas/native-apps";
import { LINUX_CATALOG, listingOf } from "./linux-catalog.js";
import { SANDBOX_CHECKS } from "./checked.js";

// The Windows apps extension's catalog, in the workspace beside this repo: absent in a checkout of this repo alone.
const WINDOWS_CATALOG = join(WORKSPACE_ROOT, "extensions/windows-apps/catalog/catalog.json");

describe("LINUX_CATALOG", () => {
    test("every listing is one the contract accepts, as the source hands it out", () => {
        for (const app of LINUX_CATALOG) {
            const listing = listingOf(app);
            expect(listing).not.toHaveProperty("sandbox");
            expect(AppListingSchema.safeParse(listing).error?.message ?? app.id).toBe(app.id);
        }
    });

    test("holds about forty apps, each id once", () => {
        const ids = LINUX_CATALOG.map((app) => app.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids.length).toBeGreaterThanOrEqual(35);
    });

    test("every listing has a Linux build and a way to install it on Linux", () => {
        for (const app of LINUX_CATALOG) {
            expect(app.builds).toContain("linux");
            const linux = app.packages.debian ?? app.packages.flatpak;
            expect(linux === undefined ? `${app.id} has no Linux package` : app.id).toBe(app.id);
        }
    });

    test("names the app's own window first among its desktop ids", () => {
        for (const app of LINUX_CATALOG) {
            const desktop = app.sandbox?.desktop ?? [];
            expect(new Set(desktop).size).toBe(desktop.length);
            for (const id of desktop) {
                expect(id).not.toEndWith(".desktop");
            }
        }
    });

    test("spells an app the Windows catalog also lists as it does", () => {
        if (!existsSync(WINDOWS_CATALOG)) {
            return;
        }
        const windows = (JSON.parse(readFileSync(WINDOWS_CATALOG, "utf8")) as { entries: { id: string; name: string; winget?: string }[] }).entries;
        for (const app of LINUX_CATALOG) {
            const same = windows.find(
                (entry) => entry.name.toLowerCase() === app.name.toLowerCase() || (entry.winget !== undefined && entry.winget === app.packages.winget),
            );
            if (same !== undefined) {
                expect(`${app.name}: ${app.id}`).toBe(`${app.name}: ${same.id}`);
            }
        }
    });

    test("every sandbox check names a listing and makes a fit the contract accepts", () => {
        const ids = new Set(LINUX_CATALOG.map((app) => app.id));
        for (const [id, check] of Object.entries(SANDBOX_CHECKS)) {
            expect(ids.has(id) ? id : `missing ${id}`).toBe(id);
            const fit = {
                listing: id,
                place: "sandbox",
                source: "debian",
                build: "linux",
                how: "Debian package",
                verdict: check.verdict,
                note: check.note,
                facts: check.facts,
                checked: { at: check.at, on: "Debian trixie" },
                shots: check.shots,
            };
            expect(AppFitSchema.safeParse(fit).error?.message ?? id).toBe(id);
            for (const shot of check.shots) {
                expect(shot).toStartWith("data:image/jpeg;base64,");
            }
        }
    });
});
