import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { unstubbed } from "@intentic/testing";
import { z } from "zod";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { backgroundJobOf } from "../../../agent/tools/jobs/background-jobs.js";
import { opt } from "../../../opt.js";
import type { SessionJudge } from "../opencode-permissions.js";
import { RUN_GONE, shellDoor, shellPaneOf, shellRouteOf } from "./opencode-shell.js";
import { shellRuns } from "./shell-runs.js";

// Where OpenCode's server outlives the daemon (held/), its shells do too, and come back to whichever daemon is there: what
// the door answers one it did not prepare itself (opencode-shell.test.ts has the rest of it).

let dir = "";
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "shell-runs-"));
});
afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
});

const SESSION = "ses_01JZ8Q4abcdefgh";
const actors = memoryFleet().conversations;
const PreparedSchema = z.object({ argv: z.array(z.string()), run: z.string() });
const NoteSchema = z.object({ note: z.string() });

const routeFor = (conversationId: string) => shellRouteOf({ ...opt("pane", shellPaneOf(SESSION, [], conversationId)), jobs: { conversationId, profile: {}, conversations: actors } });

const prepare = async (door: ReturnType<typeof shellDoor>, command: string) => {
    const plan = PreparedSchema.parse(await door["/prepare"].answer({ session: SESSION, command, cwd: WORKSPACE_ROOT }));
    return { ...plan, dir: dirname(plan.argv[plan.argv.indexOf("-f") + 1] ?? "") };
};

const judging = (route: ReturnType<typeof routeFor>): SessionJudge => unstubbed<SessionJudge>("judge", { shell: route });

test("a run an earlier daemon prepared is answered by its session's turn of now, once, and filed as its job", async () => {
    const kept = shellRuns(dir);
    const earlier = shellDoor(() => routeFor("conv-opencode-earlier"), Date.now, { door: { judgeOf: async () => undefined }, kept });
    const plan = await prepare(earlier, "cargo build --release");
    writeFileSync(join(plan.dir, "cmd"), "cargo build --release\n");

    // The turn is taken up while the shell already waits at the door.
    const taken = Promise.withResolvers<SessionJudge | undefined>();
    const later = shellDoor(() => undefined, Date.now, { door: { judgeOf: () => taken.promise }, kept });
    const answers = Promise.all([later["/output"].answer({ session: SESSION, run: plan.run ?? "", output: "Compiling\n" }), later["/done"].answer({ run: plan.run ?? "" })]);
    taken.resolve(judging(routeFor("conv-opencode-later")));
    const [output, done] = await answers;

    expect(output).toEqual({ output: "Compiling\n" });
    const id = /background job (\S+)\./u.exec(NoteSchema.parse(done).note ?? "")?.[1] ?? "";
    expect(backgroundJobOf(actors, "conv-opencode-later", id)?.dir).toBe(plan.dir);
    expect(await kept.find(plan.run ?? "")).toBeUndefined();
    rmSync(plan.dir, { recursive: true, force: true });
});

test("a command of a session no turn answers for is refused, never run as it was asked", async () => {
    const kept = shellRuns(dir);
    const door = shellDoor(() => undefined, Date.now, { door: { judgeOf: async () => undefined }, kept });
    expect(await door["/prepare"].answer({ session: SESSION, command: "ls", cwd: WORKSPACE_ROOT })).toEqual({ refused: expect.stringContaining("has ended") });
    // Its output is withheld too, rather than shown unmasked.
    expect(await door["/output"].answer({ session: SESSION, run: crypto.randomUUID(), output: "secret" })).toEqual({ withheld: RUN_GONE });
});

test("a run is on file by the id the door gave it, and by nothing else", async () => {
    const kept = shellRuns(dir);
    const facts = { session: SESSION, at: 1, masked: true };
    const run = crypto.randomUUID();
    await kept.keep("../outside", facts);
    await kept.keep(run, facts);
    expect([await kept.find("../outside"), await kept.find(run)]).toEqual([undefined, facts]);
    await kept.clear();
    expect(await kept.find(run)).toBeUndefined();
});
