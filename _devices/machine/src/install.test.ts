import { UPGRADE_ENV } from "./environments/machine-upgrade.js";
import {
    addToWindowsPathValue,
    AGENT_FLOOR_ENV,
    type CurrentCheck,
    CURRENT_FOR_MS,
    meetsFloor,
    recentlyCurrent,
    removeFromWindowsPathValue,
    selfUpdateBeforeSetup,
    type SelfUpdateIo,
    windowsPathFrom,
} from "./install.js";
import type { UpgradeOutcome } from "./upgrade.js";

const io = ({ outcome = { kind: "current", version: "1.2.3" }, ...overrides }: Partial<SelfUpdateIo> & { outcome?: UpgradeOutcome } = {}) => {
    const seen = { upgraded: false, reexec: undefined as { readonly args: readonly string[]; readonly version: string } | undefined, said: [] as string[] };
    const built: SelfUpdateIo = {
        installed: "1.2.3",
        installedAgent: () => true,
        upgrade: async () => {
            seen.upgraded = true;
            return outcome;
        },
        reexec: (args, version): never => {
            seen.reexec = { args, version };
            // The real one replaces the process; the test one has to stop the caller the same way.
            throw new Error("reexec");
        },
        ...overrides,
    };
    return { io: built, seen, say: (line: string) => void seen.said.push(line) };
};

describe("selfUpdateBeforeSetup", () => {
    const args = ["device", "setup", "--url", "https://s.example", "--pair", "p"];

    it("re-execs the new agent with the same argv after an actual update", async () => {
        const t = io({ outcome: { kind: "upgraded", from: "1.2.3", to: "1.3.0" } });
        await expect(selfUpdateBeforeSetup(t.io, {}, args, t.say)).rejects.toThrow("reexec");
        // The version is carried to the re-exec, which is how that run knows to bring the rest of the PC to the same release.
        expect(t.seen.reexec).toEqual({ args, version: "1.3.0" });
    });

    // (2026-11-20, intentic#49) An updated build the PC would not start used to end the setup with nothing paired.
    it("goes on with the build it has when the updated one cannot be started", async () => {
        const t = io({ outcome: { kind: "upgraded", from: "1.2.3", to: "1.3.0" }, reexec: () => "spawn EACCES" });
        await selfUpdateBeforeSetup(t.io, {}, args, t.say);
        expect(t.seen.said.at(-1)).toContain("continuing with 1.2.3");
    });

    // The pairing token expires, the enrollment must not. (2026-10-21) An EPERM thrown out of the agent's swap ended a
    // folder's setup before it paired, so a thrown update reads as a failed one.
    it.each([
        ["fails", async (): Promise<UpgradeOutcome> => ({ kind: "failed", reason: "the reason" })],
        [
            "throws",
            async (): Promise<UpgradeOutcome> => {
                throw new Error("the reason");
            },
        ],
    ])("continues with the installed agent when the update %s", async (_how, upgrade) => {
        const t = io({ upgrade });
        await selfUpdateBeforeSetup(t.io, {}, args, t.say);
        expect(t.seen.reexec).toBeUndefined();
        expect(t.seen.said).toEqual(["Couldn't update the agent first (the reason); continuing with 1.2.3."]);
    });

    // UPGRADE_ENV marks setup's own re-exec and one leg of a machine-wide upgrade: either is already an update.
    // (2026-10-22) The desktop app names its own release: an agent at it, or past it, sets up without asking anything.
    it.each([
        ["under the re-exec guard", {}, { [UPGRADE_ENV]: "1.3.0" }, false],
        ["for a source build", { installed: "0.0.0" }, {}, false],
        ["for a dev run", { installedAgent: () => false }, {}, false],
        ["at the release its caller asks for", { installed: "1.349.0" }, { [AGENT_FLOOR_ENV]: "1.349.0" }, false],
        ["past that release", { installed: "1.350.0" }, { [AGENT_FLOOR_ENV]: "1.349.0" }, false],
        ["below that release", { installed: "1.348.0" }, { [AGENT_FLOOR_ENV]: "1.349.0" }, true],
    ])("%s, updates or not", async (_when, overrides, env, updates) => {
        const t = io(overrides);
        await selfUpdateBeforeSetup(t.io, env, args, t.say);
        expect(t.seen.upgraded).toBe(updates);
    });

    // (2026-10-21) `ic` runs sync setup and device setup back to back for every new sandbox: the second asks nothing when
    // the first found this same release the newest moments ago.
    it("asks the release channel once for two setups minutes apart, and keeps what it found", async () => {
        let kept: CurrentCheck | undefined;
        const channel = {
            checkedCurrent: async () => kept,
            rememberCurrent: async (check: CurrentCheck) => {
                kept = check;
            },
        };
        const first = io(channel);
        await selfUpdateBeforeSetup(first.io, {}, args, first.say, 1_000_000);
        expect(first.seen.upgraded).toBe(true);
        expect(kept).toEqual({ version: "1.2.3", at: 1_000_000 });
        const second = io(channel);
        await selfUpdateBeforeSetup(second.io, {}, args, second.say, 1_000_000 + 60_000);
        expect(second.seen.upgraded).toBe(false);
    });

    it("reads only a release as a floor", () => {
        expect(meetsFloor("1.349.0", "1.349.0")).toBe(true);
        expect(meetsFloor("1.349.0", undefined)).toBe(false);
        expect(meetsFloor("1.349.0", "")).toBe(false);
        expect(meetsFloor("1.349.0", "latest")).toBe(false);
        expect(meetsFloor("0.0.0-dev", "1.349.0")).toBe(false);
    });

    it("reads a finding as current only for the same release and only for a while", () => {
        const check = { version: "1.2.3", at: 1_000 };
        expect(recentlyCurrent(check, "1.2.3", 1_000 + CURRENT_FOR_MS - 1)).toBe(true);
        expect(recentlyCurrent(check, "1.2.3", 1_000 + CURRENT_FOR_MS)).toBe(false);
        expect(recentlyCurrent(check, "1.2.4", 1_001)).toBe(false);
        expect(recentlyCurrent(check, "1.2.3", 999)).toBe(false);
        expect(recentlyCurrent(undefined, "1.2.3", 1_001)).toBe(false);
    });
});

const BIN = String.raw`C:\Users\a\.intentic\machine\bin`;

// Every existing entry stays as it was, tokens included; undefined writes nothing back.
it.each<[string, string, string | undefined]>([
    ["other entries", String.raw`%USERPROFILE%\bin;C:\tools`, String.raw`%USERPROFILE%\bin;C:\tools;${BIN}`],
    ["the folder in another case", BIN.toUpperCase(), undefined],
    ["empty entries, which are dropped", String.raw`C:\one;;C:\two;`, String.raw`C:\one;C:\two;${BIN}`],
    ["nothing", "", BIN],
])("adds the agent's folder to a PATH holding %s", (_what, path, written) => {
    expect(addToWindowsPathValue(path, BIN)).toBe(written);
});

// The mirror `uninstall --purge` runs: the caller writes the answer back under the kind it read (windowsPathFrom).
it.each<[string, string, string | undefined]>([
    ["among others", String.raw`%USERPROFILE%\bin;${BIN};C:\tools`, String.raw`%USERPROFILE%\bin;C:\tools`],
    ["twice, in another case and with a trailing backslash", `${BIN.toUpperCase()};C:\\tools;${BIN}\\`, String.raw`C:\tools`],
    ["only as the start of longer paths", String.raw`${BIN}2;${BIN}\sub`, undefined],
    ["not at all", String.raw`C:\one;;C:\two;`, undefined],
    ["beside the user's own empty entries", String.raw`C:\one;;${BIN};C:\two;`, String.raw`C:\one;;C:\two;`],
    ["alone", BIN, ""],
])("removes the agent's folder from a PATH holding it %s", (_what, path, written) => {
    expect(removeFromWindowsPathValue(path, BIN)).toBe(written);
});

// What is read here is written back whole, so every reading that is not the user's PATH as stored would replace it.
describe("windowsPathFrom", () => {
    it("keeps the value as stored, unexpanded and in any language, and its kind", () => {
        expect(windowsPathFrom({ kind: "REG_EXPAND_SZ", data: "%USERPROFILE%\\bin;C:\\Użytkownicy\\Zażółć\\narzędzia" })).toEqual({
            kind: "REG_EXPAND_SZ",
            stored: "%USERPROFILE%\\bin;C:\\Użytkownicy\\Zażółć\\narzędzia",
        });
        expect(windowsPathFrom({ kind: "REG_SZ", data: String.raw`C:\tools` })).toEqual({ kind: "REG_SZ", stored: String.raw`C:\tools` });
    });

    it("reads an empty value as empty and an absent one as an empty REG_EXPAND_SZ", () => {
        expect(windowsPathFrom({ kind: "REG_SZ", data: "" })).toEqual({ kind: "REG_SZ", stored: "" });
        expect(windowsPathFrom(undefined)).toEqual({ kind: "REG_EXPAND_SZ", stored: "" });
    });

    it("refuses a PATH of a kind it would not write back the same", () => {
        expect(() => windowsPathFrom({ kind: "REG_MULTI_SZ", data: String.raw`C:\one C:\two` })).toThrow(
            "your PATH is stored as REG_MULTI_SZ, which this installer does not rewrite",
        );
    });
});
