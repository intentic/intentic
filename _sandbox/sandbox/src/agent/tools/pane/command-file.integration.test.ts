import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeUnread, writeAgentFile } from "./command-file.js";

// A command that named a stored secret is run from a file holding its value, in a dir that stays a day for a job's
// output. What a shell makes of a script that removes itself is the shell's own, so a real bash runs each one here.

const VALUE = "t0k3n-value";
const REFERENCE = `{{secret:${"TOKEN"}}}`;
const dirs: string[] = [];
const runDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "command-file-"));
    dirs.push(dir);
    return dir;
};
afterEach(() => {
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});
const run = (dir: string, file: string) => spawnSync("bash", [file], { encoding: "utf8", env: { ...process.env, INTENTIC_PIPESTATUS_FILE: join(dir, "pipestatus") } });

test("a resolved command's file is gone before the command's own words run, and the shell still runs all of it", async () => {
    const dir = runDir();
    // Longer than any one read a shell makes of its script, so the end is read after the file is removed.
    const filler = Array.from({ length: 4_000 }, (_, index) => `: line ${String(index)} of a long command`).join("\n");
    const said = `ls ${dir}; TOKEN=${REFERENCE}\n${filler}\necho token=$TOKEN; false | true; exit 3`;
    const file = await writeAgentFile(dir, said.replace(REFERENCE, VALUE), said);
    expect(readFileSync(file, "utf8")).toContain(VALUE);

    const ran = run(dir, file);

    expect({ status: ran.status, stdout: ran.stdout, stderr: ran.stderr }).toEqual({ status: 3, stdout: `token=${VALUE}\n`, stderr: "" });
    expect(readdirSync(dir)).toEqual(["pipestatus"]);
});

test("a command that resolved nothing keeps its file, as the agent wrote it", async () => {
    const dir = runDir();
    const file = await writeAgentFile(dir, "echo hi", "echo hi");

    expect(run(dir, file).stdout).toBe("hi\n");
    expect(readFileSync(file, "utf8")).toMatch(/^trap .*echo hi\n$/u);
});

test("a resolved command no shell opened is removed once its time is up, unless its run still waits to start", async () => {
    const refused = runDir();
    const queued = runDir();
    const unparsed = runDir();
    const files = await Promise.all([refused, queued, unparsed].map((dir) => writeAgentFile(dir, `echo ${VALUE}`, `echo ${REFERENCE}`)));
    // What bin/tmux-run writes as it takes a run, and as the run ends.
    writeFileSync(join(queued, "cmd"), "");
    writeFileSync(join(unparsed, "cmd"), "");
    writeFileSync(join(unparsed, "status"), "2\n");

    await Promise.all([refused, queued, unparsed].map(removeUnread));

    expect(files.map((file) => existsSync(file))).toEqual([false, true, false]);
    // A second look, or one after the run's dir went, finds nothing to do.
    await removeUnread(refused);
    rmSync(refused, { recursive: true });
    await removeUnread(refused);
});

test("a link planted in place of the run's dir is not followed to what it names", async () => {
    const kept = runDir();
    writeFileSync(join(kept, "agent"), "root's own\n");
    const planted = join(runDir(), "run");
    symlinkSync(kept, planted);

    await removeUnread(planted);

    expect(existsSync(join(kept, "agent"))).toBe(true);
});
