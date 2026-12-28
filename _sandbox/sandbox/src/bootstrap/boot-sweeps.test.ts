import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import type { Logger } from "pino";
import type { Services } from "../composition.js";
import type { Config } from "../env.config.js";
import type { ContainerRole } from "../system/boot/container-owner.js";
import { retentionChores } from "./boot-chores.js";
import type { BootPhase } from "./boot-phase.js";
import { idleSweepLog } from "./boot-sweeps.js";

const recording = () => {
    const lines: { level: string; data: Record<string, unknown>; message: string }[] = [];
    const at = (level: string) => (data: Record<string, unknown>, message: string) => void lines.push({ level, data, message });
    return { lines, logger: { debug: at("debug"), info: at("info"), warn: at("warn") } as never };
};

const errno = (code: string): Error => Object.assign(new Error(`${code}: something`), { code });

test("a server that left mid-sweep is not a failure of the sweep", () => {
    const { lines, logger } = recording();
    const log = idleSweepLog(logger, () => 0);
    log.failed(errno("ESRCH"));
    log.succeeded();
    expect(lines.map((line) => line.level)).toEqual(["debug"]);
});

// The sweep runs every minute: a failure it keeps meeting used to be a stack every minute.
test("a failure every pass is one line, then the count hourly, then one line when a pass goes through", () => {
    const { lines, logger } = recording();
    const clock = { at: 0 };
    const log = idleSweepLog(logger, () => clock.at);
    for (let pass = 0; pass <= 60; pass += 1) {
        log.failed(errno("EACCES"));
        clock.at += 60_000;
    }
    log.succeeded();
    expect(lines.map((line) => [line.level, line.message])).toEqual([
        ["warn", "localmodel idle sweep failed"],
        ["warn", "localmodel idle sweep failed"],
        ["info", "localmodel idle sweep works again"],
    ]);
    expect(lines[1]?.data).toMatchObject({ repeated: 59 });
    expect(lines[2]?.data).toMatchObject({ after: "EACCES", repeated: 0 });
});

// Each pass is scoped by the role this daemon claimed over the container: the root's history, or the container itself.

const phaseOf = (role: Pick<ContainerRole, "roots" | "container">, retentionDays = 30): BootPhase =>
    unstubbed<BootPhase>("phase", {
        config: unstubbed<Config>("config", { historyRoot: "/nowhere/history" }),
        logger: unstubbed<Logger>("logger", {}),
        role: unstubbed<ContainerRole>("role", role),
        services: unstubbed<Services>("services", {
            sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => ({ ...SandboxSettingsSchema.parse({}), agentRetentionDays: retentionDays }) }),
            agents: unstubbed<Services["agents"]>("agents", { list: () => [] }),
            workspace: unstubbed<Services["workspace"]>("workspace", { root: "/nowhere/workspace" }),
        }),
    });

test("the retention passes are scoped by role: a guest sharing the history root prunes nothing of the root's", () => {
    const passesOf = (roots: boolean, container: boolean): string[] => retentionChores(phaseOf({ roots, container })).map((chore) => chore.name);
    const containers = ["finished-terminal-sessions", "tmp-scratch", "tmp-cargo-targets", "tmp-idle"];
    expect(passesOf(false, false)).toEqual([]);
    expect(passesOf(false, true)).toEqual(containers);
    const roots = passesOf(true, false);
    expect(roots).toEqual(expect.arrayContaining(["data-retention", "agents-aged-archive", "state-aged", "log-retention"]));
    // What needs both, the container's home and the history store, runs under neither alone.
    expect(passesOf(true, true).filter((name) => !roots.includes(name) && !containers.includes(name))).toEqual(["app-state-snapshot", "unused-computers"]);
});

test("the aged-agent archive reads the retention setting as it is when it runs, and 0 days archives nothing", async () => {
    const archive = retentionChores(phaseOf({ roots: true, container: false }, 0)).find((chore) => chore.name === "agents-aged-archive");
    // Nothing is listed for archiving when the window is off, so a chore that tried to would name what it reached for.
    await expect(archive?.run()).resolves.toBeUndefined();
});
