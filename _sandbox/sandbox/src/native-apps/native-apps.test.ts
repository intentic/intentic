import type { AppFit, AppJob, AppListing, AppSourceAnswer } from "@intentic/sandbox-contract/schemas/native-apps";
import { createNativeApps, mergeListings } from "./native-apps.js";
import { AppRefusal, type AppSource } from "./source.js";

const listing = (id: string, extra: Partial<AppListing> = {}): AppListing => ({
    id,
    name: id[0]?.toUpperCase() + id.slice(1),
    summary: "An app",
    category: "tools",
    mark: { color: "#123456" },
    builds: ["linux"],
    packages: {},
    ...extra,
});

const fit = (id: string, source: string, place = "sandbox"): AppFit => ({
    listing: id,
    place,
    source,
    build: "linux",
    how: "Debian package",
    verdict: "untested",
    facts: [],
    shots: [],
    recommended: true,
});

const empty: AppSourceAnswer = { listings: [], fits: [], installed: [], jobs: [] };

const source = (id: string, answer: AppSourceAnswer, extra: Partial<AppSource> = {}): AppSource => ({
    id,
    label: `${id} apps`,
    files: [],
    state: async () => answer,
    install: async () => {
        throw new Error("unused");
    },
    open: async () => {
        throw new Error("unused");
    },
    remove: async () => {
        throw new Error("unused");
    },
    cancel: async () => undefined,
    ...extra,
});

describe("mergeListings", () => {
    test("keeps the first source's words and every source's builds and package ids", () => {
        const merged = mergeListings([
            { ...empty, listings: [listing("discord", { builds: ["linux"], packages: { debian: "discord" } })] },
            { ...empty, listings: [listing("discord", { name: "Discord (Windows)", builds: ["windows"], packages: { winget: "Discord.Discord", debian: "other" } })] },
        ]);
        expect(merged).toHaveLength(1);
        expect(merged[0]?.name).toBe("Discord");
        expect(merged[0]?.builds).toEqual(["linux", "windows"]);
        expect(merged[0]?.packages).toEqual({ debian: "discord", winget: "Discord.Discord" });
    });
});

describe("createNativeApps", () => {
    test("names a failing source and still draws the rest", async () => {
        const apps = createNativeApps({
            debian: source("debian", { ...empty, listings: [listing("gimp")], fits: [fit("gimp", "debian")] }),
            device: source("device", empty, {
                state: async () => {
                    throw new Error("The machine agent is not answering.");
                },
            }),
            extensions: async () => [],
        });
        const state = await apps.state();
        expect(state.listings.map((entry) => entry.id)).toEqual(["gimp"]);
        expect(state.fits).toHaveLength(1);
        expect(state.sources.find((status) => status.source === "device")?.problem).toBe("The machine agent is not answering.");
        expect(state.places.map((place) => place.place)).toEqual(["sandbox"]);
    });

    test("stands on a source's last answer when a later read fails, so the catalog and a job under way stay", async () => {
        const job: AppJob = {
            id: "1",
            op: "install",
            listing: "filezilla",
            name: "FileZilla",
            place: "sandbox",
            source: "debian",
            mark: { color: "#123456" },
            phase: "install",
            fixable: false,
            startedAt: "2026-12-22T00:00:00.000Z",
            updatedAt: "2026-12-22T00:00:00.000Z",
        };
        let failing = false;
        const failsLater = <T>(answer: T) => async (): Promise<T> => {
            if (failing) {
                throw new Error("ESRCH: no such process, read");
            }
            return answer;
        };
        const answer = { ...empty, listings: [listing("filezilla")], fits: [fit("filezilla", "debian")], jobs: [job] };
        const apps = createNativeApps({
            debian: source("debian", empty, { state: failsLater(answer) }),
            device: source("device", empty, {
                places: async () => [{ place: "device:ada-pc", label: "ada-pc", os: "linux", online: true }],
                state: failsLater(empty),
                fitsFor: async () => [fit("filezilla", "device", "device:ada-pc")],
            }),
            extensions: async () => [],
        });
        const before = await apps.state();
        expect(before.fits).toHaveLength(2);
        failing = true;
        const after = await apps.state();
        expect({ ...after, sources: [] }).toEqual({ ...before, sources: [] });
        expect(after.sources.map((status) => status.problem)).toEqual(["ESRCH: no such process, read", "ESRCH: no such process, read"]);
        failing = false;
        expect((await apps.state()).sources.some((status) => status.problem !== undefined)).toBe(false);
    });

    test("drops what a source says on another source's behalf, or for a place that does not exist", async () => {
        const apps = createNativeApps({
            debian: source("debian", { ...empty, listings: [listing("gimp")], fits: [fit("gimp", "debian"), fit("gimp", "device"), fit("gimp", "debian", "device:gone")] }),
            device: source("device", empty),
            extensions: async () => [],
        });
        expect((await apps.state()).fits).toEqual([fit("gimp", "debian")]);
    });

    test("asks the second pass with the merged listings and the computers it named", async () => {
        const seen: string[] = [];
        const apps = createNativeApps({
            debian: source("debian", { ...empty, listings: [listing("gimp", { packages: { winget: "GIMP.GIMP" } })] }),
            device: source("device", empty, {
                places: async () => [{ place: "device:ada-pc", label: "ada-pc", os: "windows", online: true }],
                fitsFor: async (listings, places) => {
                    seen.push(...listings.map((entry) => entry.packages.winget ?? ""));
                    return places.filter((place) => place.os === "windows").map((place) => ({ ...fit("gimp", "device", place.place), build: "windows", how: "winget" }));
                },
            }),
            extensions: async () => [],
        });
        const state = await apps.state();
        expect(seen).toEqual(["GIMP.GIMP"]);
        expect(state.fits.map((entry) => `${entry.source}@${entry.place}`)).toEqual(["device@device:ada-pc"]);
    });

    test("hands a file to the source that takes its type, and refuses one nobody takes", async () => {
        const taker = source("intentic.windows-apps", empty, { files: [".exe", ".msi"], installFile: async () => { throw new Error("taken"); } });
        const apps = createNativeApps({ debian: source("debian", empty), device: source("device", empty), extensions: async () => [taker] });
        expect((await apps.sourceOfFile("uploads/Setup.EXE")).id).toBe("intentic.windows-apps");
        const refused = await apps.sourceOfFile("notes.txt").catch((error: unknown) => error);
        expect(refused).toBeInstanceOf(AppRefusal);
        expect(refused instanceof AppRefusal ? refused.message : "").toBe("Only these kinds of file install here: .exe, .msi.");
    });
});
