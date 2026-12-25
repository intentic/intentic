import { type Rule, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import { createBackup } from "../../../git/remote/backup/backup-status.js";
import { commitFiles, sh, tempDir } from "../tests/land-workspace.testing.js";
import { pushLanded } from "./push-landed.js";

// The back-up rule over real git (whether a branch tracks a remote is git's to say) and the real backup engine it goes
// through, with the push runs faked: what is decided here is which repositories are pushed and how, not how a push goes
// (git/ops/push-run.integration.test.ts).

// A repo on `main` with one commit, cloned from a bare origin so its branch tracks `origin/main`, and one commit more, as
// the land's version commit the rule follows. `unpublished` leaves it on a branch the remote does not have.
const cloned = async (unpublished = false): Promise<string> => {
    const [source, origin, clone] = [await tempDir(), await tempDir(), await tempDir()];
    await sh(source, "init", "-q", "-b", "main");
    await commitFiles(source, { "a.txt": "one\n" });
    await sh(source, "clone", "-q", "--bare", source, origin);
    await sh(source, "clone", "-q", origin, clone);
    if (unpublished) {
        await sh(clone, "checkout", "-q", "-b", "feature");
    }
    await commitFiles(clone, { "a.txt": "landed\n" });
    return clone;
};

const VERSION: Rule = { id: "auto-version", label: "Save", moment: "agent.landed", action: { kind: "builtin", name: "version-landed" }, enabled: true };
const PUSH: Rule = { id: "auto-push", label: "Back up", moment: "agent.landed", action: { kind: "builtin", name: "push-landed" }, enabled: true };

interface Started {
    readonly repo: string;
    readonly dir: string;
    readonly again: boolean | undefined;
}

type Start = Services["pushRuns"]["start"];

const services = (dirs: Readonly<Record<string, string>>, mode: "hands-on" | "hands-off" = "hands-on", failing?: string) => {
    const started: Started[] = [];
    const fired: string[] = [];
    const logger = unstubbed<Services["logger"]>("logger", { info: () => {}, warn: () => {}, debug: () => {} });
    const start: Start = async (repoId, dir, options) => {
        if (repoId === failing) {
            throw new Error("terminal gone");
        }
        started.push({ repo: repoId, dir, again: options.again });
    };
    const backup = createBackup({
        workspace: { root: "/unused" },
        mainDir: (id) => dirs[id] ?? `/missing/${id}`,
        settings: async () => SandboxSettingsSchema.parse({ mode }),
        pushRuns: unstubbed<Services["pushRuns"]>("pushRuns", {
            start,
            state: (repoId) => ({ status: "idle", repo: repoId, command: "", output: "" }),
            onSettled: () => () => {},
        }),
        activity: unstubbed<Services["activity"]>("activity", {}),
        logger,
    });
    const fake = unstubbed<Pick<Services, "backup" | "ruleFirings" | "logger">>("services", {
        backup,
        ruleFirings: unstubbed<Services["ruleFirings"]>("ruleFirings", {
            stamp: async (id) => {
                fired.push(id);
            },
        }),
        logger,
    });
    return { fake, started, fired };
};

test("each committed repository whose branch tracks a remote is pushed, asking for one more if one runs; one that cannot start stops no other", async () => {
    const [app, broken, site] = [await cloned(), await cloned(), await cloned()];
    const { fake, started, fired } = services({ app, broken, site }, "hands-on", "broken");
    await pushLanded(fake, [VERSION, PUSH], ["app", "broken", "site"]);
    expect(started).toEqual([
        { repo: "app", dir: app, again: true },
        { repo: "site", dir: site, again: true },
    ]);
    expect(fired).toEqual(["auto-push", "auto-push"]);
});

test("nothing is pushed without the back-up rule or past what it is narrowed to", async () => {
    const { fake, started, fired } = services({ app: await cloned(), site: await cloned() });
    await pushLanded(fake, [VERSION], ["app", "site"]);
    await pushLanded(fake, [VERSION, { ...PUSH, enabled: false }], ["app", "site"]);
    expect([started, fired]).toEqual([[], []]);
    await pushLanded(fake, [VERSION, { ...PUSH, when: { repo: "site" } }], ["app", "site"]);
    expect(started.map((run) => run.repo)).toEqual(["site"]);
});

// Publishing a branch the remote does not have is the owner's call in a hands-on sandbox, made once with Back up.
test("a branch the remote does not have is left alone hands-on, and published hands-off", async () => {
    const unpublished = await cloned(true);
    const local = await tempDir();
    await sh(local, "init", "-q", "-b", "main");
    await commitFiles(local, { "a.txt": "one\n" });
    const handsOn = services({ local, unpublished });
    await pushLanded(handsOn.fake, [VERSION, PUSH], ["local", "unpublished"]);
    expect(handsOn.started).toEqual([]);
    const handsOff = services({ unpublished }, "hands-off");
    await pushLanded(handsOff.fake, [VERSION, PUSH], ["unpublished"]);
    expect(handsOff.started).toEqual([{ repo: "unpublished", dir: unpublished, again: true }]);
});
