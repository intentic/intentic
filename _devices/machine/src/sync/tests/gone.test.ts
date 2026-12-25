import { newSleepers, type Sleepers } from "../../device/sandbox-rounds/sleep.js";
import { asleepSandboxes, noteSleeps } from "../asleep.js";
import type { Pairing } from "../config.js";
import { labelValue, syncEnvironmentFrom } from "../environment.js";
import { dockerStep, GONE_RECHECK_MS, GONE_RETIRE_MS, goneStep, keptHere, localVerdict, retiresAt, trashedSlugs } from "../gone.js";
import { comparableFolder, siblingClash, siblingFoldersIn } from "../siblings.js";

describe("goneStep", () => {
    const since = 1_000_000;

    it("asks a gone sandbox again at most hourly", () => {
        expect(goneStep({ goneSince: since }, since + GONE_RECHECK_MS - 1)).toBe("wait");
        expect(goneStep({ goneSince: since }, since + GONE_RECHECK_MS)).toBe("recheck");
        expect(goneStep({ goneSince: since, goneCheckedAt: since + 5 * GONE_RECHECK_MS }, since + 5 * GONE_RECHECK_MS + 1)).toBe("wait");
    });

    it("retires it past the trash window, but only on a verdict asked within the hour", () => {
        const late = since + GONE_RETIRE_MS + 1;
        expect(goneStep({ goneSince: since, goneCheckedAt: late - 60_000 }, late)).toBe("retire");
        // An agent that was off for the week asks once before retiring anything.
        expect(goneStep({ goneSince: since, goneCheckedAt: since }, late)).toBe("recheck");
        expect(retiresAt(since)).toBe(since + GONE_RETIRE_MS);
    });
});

describe("localVerdict", () => {
    const slugs = ["sandbox-2e8d89d75865", "2e8d89d75865"];

    // Docker Desktop not started yet answers no listing: never read as absence.
    it.each<[ReturnType<typeof localVerdict>, string[] | undefined, string[] | undefined]>([
        ["here", ["2e8d89d75865"], undefined],
        ["trashed", [], ["sandbox-2e8d89d75865"]],
        ["gone", ["another"], ["another-too"]],
        ["unknown", undefined, []],
        ["unknown", [], undefined],
    ])("is %s when ic lists %j and its trash holds %j", (verdict, listed, trashed) => {
        expect(localVerdict(slugs, listed, trashed)).toBe(verdict);
    });
});

describe("keptHere", () => {
    it("is a sandbox reached through Docker, or one ic has listed here before, and nothing else", () => {
        expect(keptHere({ transport: "docker", container: "intentic-sandbox-x" })).toBe(true);
        expect(keptHere({ icSlug: "x" })).toBe(true);
        // A hosted sandbox, or one on another computer: absent from every listing here, which says nothing.
        expect(keptHere({})).toBe(false);
        expect(keptHere({ transport: "docker" })).toBe(false);
    });
});

describe("trashedSlugs", () => {
    it("reads ic's own trash lines, and nothing of the live listing above them", () => {
        const listing = [
            "running   sandbox-live",
            "stopped   sandbox-asleep",
            "",
            "removed, still recoverable ('ic sandbox restore <slug>'):",
            "removed   sandbox-8a8171848c91 (6 day(s) left)",
            "removed   my-blog (1 day(s) left)",
        ].join("\n");
        expect(trashedSlugs(listing)).toEqual(["sandbox-8a8171848c91", "my-blog"]);
        expect(trashedSlugs("running   sandbox-live\n")).toEqual([]);
    });
});

describe("dockerStep", () => {
    it.each(["serves", "stopped", "unknown"] as const)("keeps a container the engine says %s", (container) => {
        expect(dockerStep({ container, local: "gone", enrolled: true, answering: false })).toBe("keep");
    });
    // (2026-10-06) ic here holding it nowhere while it answers at its address is a sandbox that moved, not one gone; onto ssh
    // it goes only while it answers, with an enrollment to ride. Listed, a swap is moving it under its name.
    it.each([
        ["here", true, true, "keep"],
        ["trashed", true, true, "pause-trashed"],
        ["gone", true, false, "gone"],
        ["gone", true, true, "ssh"],
        ["gone", false, true, "pause-missing"],
        ["unknown", true, true, "ssh"],
        ["unknown", true, false, "pause-missing"],
        ["unknown", false, true, "pause-missing"],
    ] as const)("once the container is missing: ic says %s, enrolled %s, answering %s: %s", (local, enrolled, answering, step) => {
        expect(dockerStep({ container: "missing", local, enrolled, answering })).toBe(step);
    });
});

// WHICH ENVIRONMENT OF A PC this agent is, and the names derived from it.
describe("syncEnvironmentFrom", () => {
    // Docker Desktop runs every Linux container on WSL's kernel: that alone is no distro.
    it.each<[Parameters<typeof syncEnvironmentFrom>, string, boolean]>([
        [["win32", undefined, undefined, undefined], "windows", false],
        [["darwin", undefined, undefined, undefined], "macos", false],
        [["linux", "Linux version 6.8.0-generic", undefined, undefined], "linux", false],
        [["linux", "Linux version 6.6.87.2-microsoft-standard-WSL2", "Ubuntu-24.04", undefined], "Ubuntu-24.04", true],
        [["linux", "microsoft-standard-WSL2", undefined, 'NAME="Arch Linux"\n', true], "Arch Linux", true],
        [["linux", "microsoft-standard-WSL2", undefined, 'NAME="Debian GNU/Linux"\n', false], "linux", false],
    ])("reads %j as %s", (facts, name, wsl) => {
        expect(syncEnvironmentFrom(...facts)).toEqual({ name, wsl });
    });
});

describe("labels", () => {
    it("holds a value to Mutagen's rule: 63 characters at most, of letters, digits, '-', '_' and '.', ending on either side in a letter or digit", () => {
        expect(labelValue("m-0123-windows")).toBe("m-0123-windows");
        expect(labelValue("--Arch Linux!!")).toBe("Arch-Linux");
        const long = labelValue(`m-${"a".repeat(80)}-Ubuntu`);
        expect(long.length).toBeLessThanOrEqual(63);
        expect(long).toMatch(/^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$/);
        // Two long values with one head stay apart.
        expect(labelValue(`m-${"a".repeat(80)}-Debian`)).not.toBe(long);
    });
});

// ONE FOLDER, ONE SYNC, across the two sides of a PC.
describe("comparableFolder", () => {
    it.each<[string, Parameters<typeof comparableFolder>, string | undefined]>([
        ["a drive folder from Windows, case folded as NTFS folds it", ["C:\\Users\\dev\\Code\\App", "windows"], "drive:c/users/dev/code/app"],
        ["it from a distro", ["/mnt/c/Users/dev/code/app", "wsl", "Ubuntu"], "drive:c/users/dev/code/app"],
        ["a distro's own folder from Windows, its case kept", ["\\\\wsl.localhost\\Ubuntu\\home\\ada\\App", "windows"], "wsl:ubuntu/home/ada/App"],
        ["it under the older share name", ["\\\\wsl$\\Ubuntu\\home\\ada\\App", "windows"], "wsl:ubuntu/home/ada/App"],
        ["it from the distro", ["/home/ada/App", "wsl", "Ubuntu"], "wsl:ubuntu/home/ada/App"],
        ["a share neither side can name", ["\\\\fileserver\\team\\app", "windows"], undefined],
    ])("spells %s", (_what, asked, spelling) => {
        expect(comparableFolder(...asked)).toBe(spelling);
    });
});

describe("siblingClash", () => {
    const fromDistro = [{ environment: "wsl:Ubuntu", localDir: "/mnt/c/Code/app", sandboxId: "sandbox-a" }];
    const fromWindows = [{ environment: "windows", localDir: "C:\\Code\\app", sandboxId: "sandbox-b" }];

    it("finds a distro's folder from the Windows side, and the Windows side's from a distro", () => {
        expect(siblingClash("C:\\code\\APP\\src", { side: "windows" }, fromDistro)).toEqual(fromDistro[0]);
        expect(siblingClash("/mnt/c/code", { side: "wsl", distro: "Ubuntu" }, fromWindows)).toEqual(fromWindows[0]);
        expect(siblingClash("D:\\code\\app", { side: "windows" }, fromDistro)).toBeUndefined();
    });

    it("reads another side's sync.json for its folders only, and an unreadable one as unread", () => {
        expect(
            siblingFoldersIn(
                JSON.stringify({
                    pairings: [
                        { sandboxId: "a", localDir: "/x" },
                        { sandboxId: "b", mode: "mirror" },
                    ],
                }),
                "wsl:Ubuntu",
            ),
        ).toEqual([{ environment: "wsl:Ubuntu", localDir: "/x", sandboxId: "a" }]);
        expect(siblingFoldersIn("{ torn", "wsl:Ubuntu")).toBeUndefined();
        expect(siblingFoldersIn("{}", "wsl:Ubuntu")).toBeUndefined();
    });
});

// (2026-12-04) Which paired sandboxes a pass leaves be because this computer's keeper knows they sleep, and the one line
// each sleep and each waking is said in: before, the watcher posted a report every 15 s to a sleeping sandbox all night.

const ASLEEP_URL = "https://sandbox-0f7a99a0601e.sbx.example.dev";
const asleepPairing = (over: Partial<Pairing> = {}): Pairing => ({ sandboxUrl: ASLEEP_URL, sandboxId: "sandbox-0f7a99a0601e-sbx-example-dev", mode: "sync", ...over });
const sleepers = (...slugs: string[]): Sleepers => ({ ...newSleepers(), slugs: new Set(slugs) });

describe("asleepSandboxes", () => {
    it("names a sandbox asleep under the slug its address carries, or the one ic listed it under", () => {
        expect([...asleepSandboxes([asleepPairing()], sleepers("sandbox-0f7a99a0601e"))]).toEqual(["sandbox-0f7a99a0601e-sbx-example-dev"]);
        const listed = asleepPairing({ sandboxUrl: "https://shop.example.dev", sandboxId: "shop", icSlug: "sandbox-shop" });
        expect([...asleepSandboxes([listed], sleepers("sandbox-shop"))]).toEqual(["shop"]);
    });
});

describe("noteSleeps", () => {
    const ID = "sandbox-0f7a99a0601e-sbx-example-dev";

    it("says a sleep once however many passes it lasts, then the waking once, and answers the sandbox that woke", () => {
        const known = new Set<string>();
        const said: string[] = [];
        const say = (line: string): void => void said.push(line);
        expect(noteSleeps(known, new Set([ID]), [asleepPairing()], say)).toEqual([]);
        expect(noteSleeps(known, new Set([ID]), [asleepPairing()], say)).toEqual([]);
        expect(said).toEqual([`  ${ID}: its sandbox is asleep on this computer, so file sync and port mirroring ask it nothing until it wakes.`]);
        expect(noteSleeps(known, new Set(), [asleepPairing()], say)).toEqual([ID]);
        expect(said.at(-1)).toBe(`  ${ID}: its sandbox is awake again, so file sync and port mirroring ask it again now.`);
        expect(noteSleeps(known, new Set(), [asleepPairing()], say)).toEqual([]);
        expect(said).toHaveLength(2);
    });
});
