import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { requires } from "@intentic/testing/requires";
import { createAppJobs } from "./app-jobs.js";
import { aptInstall } from "./managers.js";

// The root script an apt install runs, in a real shell over an apt-get that notes what it was asked. Reached the way
// sudo's or pkexec's is: in a process group the agent's signals never arrive at.

const linux = requires(process.platform === "linux", "setsid, which stands in for sudo's process group");

let dir: string;
let path: string | undefined;

const program = async (name: string, lines: readonly string[]): Promise<void> => {
    const file = join(dir, "bin", name);
    await writeFile(file, ["#!/bin/sh", ...lines, ""].join("\n"));
    await chmod(file, 0o755);
};

const ran = async (): Promise<string[]> => (await readFile(join(dir, "ran"), "utf8")).trim().split("\n");

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "apt-install-"));
    await mkdir(join(dir, "bin"));
    path = process.env["PATH"];
    process.env["PATH"] = `${join(dir, "bin")}:${path ?? ""}`;
    // A handler, not "ignore": what is ignored stays ignored in every program started from it, apt-get included.
    await program("as-root", ["trap : TERM", 'setsid -w "$@"']);
    // Each step waits for the test's word, a file, and says what it is at the way apt's status lines do.
    await program("apt-get", [
        `case "$*" in *--download-only*) step=download; line=dlstatus:1:10:Retrieving;; update*) step=update; line=;; *) step=dpkg; line=pmstatus:gimp:50:Unpacking;; esac`,
        `echo "$step" >> ${join(dir, "ran")}`,
        `echo "$line"`,
        `[ "$step" = update ] || while [ ! -e ${dir}/$step.go ]; do sleep 0.05; done`,
        `echo "$step finished" >> ${join(dir, "ran")}`,
    ]);
});

afterEach(async () => {
    process.env["PATH"] = path;
    await rm(dir, { recursive: true, force: true });
});

const install = () => {
    const jobs = createAppJobs();
    const undone: string[] = [];
    const job = jobs.start({
        op: "install",
        name: "GIMP",
        plan: aptInstall("gimp", async () => ({ prefix: ["as-root"], asks: false })),
        undo: async () => void undone.push("gimp"),
    });
    return { jobs, job, undone };
};

test.skipIf(!linux.runs)(linux.title("an apt install fetches first and then installs, and ends done"), async () => {
    await writeFile(join(dir, "download.go"), "");
    await writeFile(join(dir, "dpkg.go"), "");
    const { jobs, job } = install();
    await jobs.idle();
    expect(jobs.read(job.id)?.phase).toBe("done");
    expect(await ran()).toEqual(["update", "update finished", "download", "download finished", "dpkg", "dpkg finished"]);
});

test.skipIf(!linux.runs)(linux.title("a cancel ends root's download, and dpkg never starts"), async () => {
    const { jobs, job } = install();
    await waitFor(async () => {
        expect(await ran()).toContain("download");
        expect(jobs.read(job.id)?.progress).not.toBeUndefined();
    }, SETTLES);
    expect(jobs.cancel(job.id)).toBe("stopping");
    await jobs.idle();
    expect(jobs.read(job.id)?.phase).toBe("cancelled");
    expect(await ran()).toEqual(["update", "update finished", "download"]);
});

test.skipIf(!linux.runs)(linux.title("a cancel once dpkg is at work lets it finish, and then undoes the install"), async () => {
    await writeFile(join(dir, "download.go"), "");
    const { jobs, job, undone } = install();
    await waitFor(() => expect(jobs.read(job.id)?.detail).toBe("Unpacking"), SETTLES);
    expect(jobs.cancel(job.id)).toBe("waiting");
    await writeFile(join(dir, "dpkg.go"), "");
    await jobs.idle();
    expect((await ran()).at(-1)).toBe("dpkg finished");
    expect(undone).toEqual(["gimp"]);
    expect(jobs.read(job.id)?.phase).toBe("cancelled");
});
