import type { AppsState, ArchiveHit } from "@intentic/sandbox-contract/schemas/native-apps";
import { archiveAnswered, archiveAsked, archiveIdle, archiveProblemKey, archiveQueryOf, withHit } from "./debianArchive";

const state: AppsState = {
    places: [],
    listings: [
        {
            id: "gimp",
            name: "GIMP",
            summary: "Image editor",
            category: "design",
            mark: { color: "#5C5543" },
            builds: ["linux"],
            packages: {},
        },
    ],
    fits: [
        {
            listing: "gimp",
            place: "sandbox",
            source: "debian",
            build: "linux",
            how: "Debian package",
            verdict: "works",
            facts: [],
            shots: [],
            recommended: true,
        },
    ],
    installed: [],
    jobs: [],
    sources: [],
};

const hit = (id: string): ArchiveHit => ({
    listing: {
        id,
        name: "Geany",
        summary: "A small editor",
        category: "tools",
        mark: { color: "#646464" },
        builds: ["linux"],
        packages: { debian: "geany" },
    },
    fit: {
        listing: id,
        place: "sandbox",
        source: "debian",
        build: "linux",
        how: "Debian package",
        verdict: "untested",
        facts: [],
        shots: [],
        recommended: true,
        archive: { version: "2.0-2" },
    },
});

test("a search asks Debian only in the sandbox, for two characters or more", () => {
    expect(archiveQueryOf("g", "sandbox", true)).toBeUndefined();
    expect(archiveQueryOf("geany", "device:ada", true)).toBeUndefined();
    expect(archiveQueryOf("geany", "sandbox", false)).toBeUndefined();
    expect(archiveQueryOf("  geany  ", "sandbox", true)).toEqual({ q: "geany" });
});

test("a Debian app joins the page, and a curated one stays the one listing", () => {
    const extra = withHit(state, hit("geany"));
    expect(extra.listings.map((listing) => listing.id)).toEqual(["gimp", "geany"]);
    expect(extra.fits).toHaveLength(2);
    expect(withHit(extra, hit("geany"))).toBe(extra);
});

test("an answer in flight hides the empty offer, and a failed read shows no hits", () => {
    expect(archiveIdle().pending).toBe(false);
    expect(archiveAsked().pending).toBe(true);
    const failed = archiveAnswered({ hits: [hit("geany")], problem: "signature" });
    expect(failed.hits).toEqual([]);
    expect(failed.problem).toBe("signature");
    expect(archiveProblemKey("offline")).toBe("run.apps.debianListOffline");
    expect(archiveAnswered({ hits: [hit("geany")] }).hits).toHaveLength(1);
});

test("a failed next page leaves the previous hits and their total in place for another press", () => {
    const first = archiveAnswered({ hits: [hit("one")], total: 2 });
    const failed = archiveAnswered({ hits: [], problem: "offline" }, first);
    expect(failed.hits).toEqual(first.hits);
    expect(failed.total).toBe(2);
    expect(failed.pending).toBe(false);
    const complete = archiveAnswered({ hits: [hit("two")], total: 2 }, failed);
    expect(complete.hits.map((each) => each.listing.id)).toEqual(["one", "two"]);
    expect(complete.problem).toBeUndefined();
    expect(complete.hits.length).toBe(complete.total);
    expect(archiveAnswered({ hits: [hit("old")] }).total).toBe(1);
});
