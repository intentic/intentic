import { FleetConfigSchema } from "./config.js";
import { fleetUnitText, mergedSettings } from "./fleet-install.js";

/* What `ci-fleet install` writes, decided without root: the unit that runs the service and the settings it keeps. */

test("the unit runs the root-owned copy's serve, and comes back after an update's exit", () => {
    const unit = fleetUnitText();
    expect(unit).toContain("ExecStart=/usr/local/lib/intentic-ci/intentic-machine ci-fleet serve");
    expect(unit).toContain("Restart=always");
    expect(unit).toContain("WantedBy=multi-user.target");
});

test("a reinstall keeps the settings it is not told to change, and takes those it is", () => {
    const before = { user: "radarsu", cacheRoot: "/srv/ci-cache", prune: { wholeDocker: true }, slots: { usable: 9 } };
    expect(mergedSettings(before, { user: "radarsu" })).toEqual(before);
    expect(mergedSettings(before, { user: "ci", wholeDocker: false, slotsUsable: 12 })).toEqual({
        user: "ci",
        cacheRoot: "/srv/ci-cache",
        prune: { wholeDocker: false },
        slots: { usable: 12 },
    });
});

test("only what somebody chose is written: a default frozen into the file outlives the release that changes it", () => {
    expect(mergedSettings(undefined, { user: "root" })).toEqual({ user: "root" });
    expect(FleetConfigSchema.parse(mergedSettings(undefined, { user: "root" }))).toMatchObject({ cacheRoot: "/ci-cache", updates: true, prune: { run: true, wholeDocker: false }, keeper: { enabled: true } });
});

test("a file from before 2026-12-22 turns the upkeep on, and says whether the whole Docker was handed over", () => {
    // omen's: every install wrote the default, which read as somebody's choice and kept Docker unpruned for thirteen days.
    const omen = { enabled: false, runnerCache: "/var/cache/intentic-ci", imageAge: "48h", buildCacheMax: "40GB", diagDays: 14, forceAfterHours: 24, pressurePercent: 80 };
    expect(FleetConfigSchema.parse({ user: "radarsu", prune: omen }).prune).toMatchObject({ run: true, wholeDocker: false, shortPercent: 15 });
    // z440's, installed with --prune.
    expect(FleetConfigSchema.parse({ user: "radarsu", prune: { ...omen, enabled: true } }).prune).toMatchObject({ run: true, wholeDocker: true });
    expect(FleetConfigSchema.parse({ user: "radarsu", prune: { run: false } }).prune.run).toBe(false);
    // A reinstall takes the words nothing reads any more out of the file.
    expect(mergedSettings({ prune: omen }, { user: "radarsu" })).toEqual({ user: "radarsu", prune: { runnerCache: "/var/cache/intentic-ci", buildCacheMax: "40GB" } });
    expect(mergedSettings({ prune: { enabled: true, diagDays: 14 } }, { user: "radarsu" })).toEqual({ user: "radarsu", prune: { wholeDocker: true } });
});
