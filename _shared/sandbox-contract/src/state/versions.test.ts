import { compareVersions, DEV_VERSION, isBehind, isNewer, parseVersion } from "./versions.js";

test("compareVersions orders releases numerically, a release ahead of its prereleases, and anything unparseable last", () => {
    // Newest first; each is later than the one after it.
    const ordered = [`v1.10.0`, `1.2.0`, `1.2.0-rc.10`, `1.2.0-rc.9`, `1.2.0-rc.1.1`, `1.2.0-rc.1`, `1.2.0-alpha`, `1.2.0-1`, `1.1.9`, `0.0.1`, `unknown`];
    for (const [at, later] of ordered.entries()) {
        for (const earlier of ordered.slice(at + 1)) {
            expect([later, earlier, compareVersions(later, earlier), compareVersions(earlier, later)]).toEqual([later, earlier, 1, -1]);
        }
    }
    for (const same of [`V1.2.0`, `1.2.0+build.5`, `1.2`]) {
        expect(compareVersions(same, `1.2.0`)).toBe(0);
    }
    expect(compareVersions("latest", "")).toBe(0);
    expect(isNewer("1.2.10", "1.2.9")).toBe(true);
    expect(isNewer("1.2.3", "1.2.3")).toBe(false);
});

// Every way of not knowing resolves to silence: a nag to somebody who can do nothing about it is worse than none.
test.each([
    ["1.182.0", "1.183.0", true],
    ["1.183.0", "1.183.0", false],
    ["1.184.0", "1.183.0", false],
    // What every agent shipped before the release stamp carried.
    ["0.1.0", "1.183.0", true],
    [undefined, "1.183.0", false],
    ["1.182.0", undefined, false],
    [DEV_VERSION, "1.183.0", false],
    // Read by its numeric prefix, which can withhold a nag and never invent one.
    ["1.2.0-rc.1", "1.183.0", true],
    ["1.2.0-rc.1", "1.2.0", false],
])("isBehind(%s, %s) is %s", (version, latest, behind) => {
    expect(isBehind(version, latest)).toBe(behind);
});

test("parseVersion reads the parts and the prerelease", () => {
    expect(parseVersion("v1.2.3-rc.1+abc")).toEqual({ parts: [1, 2, 3], prerelease: ["rc", "1"] });
    expect(parseVersion("1.x")).toBeUndefined();
});
