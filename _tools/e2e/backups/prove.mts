import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

// What a sandbox's backups promise, held against restic itself and a real sandbox's volumes: weeks of generations, a
// workspace lost without anyone noticing, a damaged repository, a backup that would not restore, a repository from before
// generations, and the ways back out. Everything it makes is its own (a throwaway home, container and volumes, named
// `backupproof-<pid>`) and is removed at the end, whatever happened. `ic`'s own tests cover the decisions; this is for
// what only the real tools can show.
//   node --experimental-strip-types backups/prove.mts --ic <binary> [--old-ic <binary>] [--image <a sandbox image>] [--keep]

const { values: args } = parseArgs({
    options: {
        ic: { type: "string" },
        "old-ic": { type: "string" },
        image: { type: "string", default: "ghcr.io/intentic/sandbox:stable" },
        dir: { type: "string", default: "/tmp" },
        keep: { type: "boolean", default: false },
    },
});
if (args.ic === undefined) {
    throw new Error("--ic <binary> is what is proved");
}
const ic = args.ic;
const RESTIC = /RESTIC_IMAGE: str =\s*"([^"]+)"/.exec(
    readFileSync(new URL("../../../_hosts/ic/src/sandbox/backup/restic.blood", import.meta.url), "utf8"),
)![1]!;

const slug = `backupproof-${String(process.pid)}`;
const home = mkdtempSync(join(args.dir, "backup-proof-"));
const container = `intentic-sandbox-${slug}`;
const [work, history] = [`intentic-workspace-${slug}`, `intentic-history-${slug}`];
const repo = join(home, "backups", slug, "repo");
const key = join(home, "keys", `backup-${slug}.key`);
const env = { ...process.env, INTENTIC_HOME: home, INTENTIC_NO_AUTOSTART: "1" };

const docker = (...words: string[]): string => execFileSync("docker", words, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const inside = (script: string): string => docker("exec", container, "sh", "-c", script);
const restic = (script: string, at = repo): string =>
    docker("run", "--rm", "--network", "none", "-e", "RESTIC_REPOSITORY=/repo", "-e", "RESTIC_PASSWORD_FILE=/key", "-v", `${at}:/repo`, "-v", `${key}:/key:ro`, "-v", `${work}:/src/work`, "-v", `${history}:/src/history`, "--entrypoint", "sh", RESTIC, "-c", script);

// What `ic` answers with, the fields this reads.
interface Look {
    readonly result: string;
    readonly said?: string;
    readonly database?: boolean;
    readonly files?: number;
    readonly compared?: number;
}
interface Backups {
    readonly generations: readonly { readonly id: string; readonly doubt?: string }[];
    readonly test: Look;
    readonly check: Look;
    readonly outside: { readonly at: number };
    readonly gaveUp?: unknown;
}
interface Answer {
    readonly result: string;
    readonly found: readonly string[];
    readonly folders: readonly string[];
    readonly conversations: boolean;
    readonly snapshot: string;
    readonly reason?: string;
}
interface Ran {
    readonly code: number;
    readonly out: string;
}
const run = (binary: string, ...words: string[]): Ran => {
    const ran = spawnSync(binary, ["sandbox", ...words], { env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    return { code: ran.status ?? -1, out: `${ran.stdout}${ran.stderr}` };
};
const answer = <Shape = Answer,>(ran: Ran): Shape => {
    const line = ran.out.split("\n").findLast((one) => one.startsWith("{") || one.startsWith("["));
    if (line === undefined) {
        throw new Error(`no JSON in: ${ran.out}`);
    }
    return JSON.parse(line) as Shape;
};
const row = (): Backups => {
    const rows = answer<{ slug: string; backups: Backups }[]>(run(ic, "list", "--json"));
    return rows.find((one) => one.slug === slug)!.backups;
};
const snapshots = (at = repo): { id: string; time: string; tags: string[] }[] => JSON.parse(restic("restic snapshots --json --no-lock", at));

let failed = 0;
const proves = (what: string, held: boolean, saw: string): void => {
    failed += held ? 0 : 1;
    console.log(`${held ? "holds" : "FAILS"}  ${what}${saw === "" ? "" : ` (${saw})`}`);
};

// The computer may be busy, and then a check rightly waits; here it is asked until it has an answer.
const checked = (): Answer => {
    for (let tries = 0; tries < 40; tries += 1) {
        const said = answer(run(ic, "backup-check", slug, "--json"));
        if (said.result !== "postponed") {
            return said;
        }
        console.log(`       (${String(said.reason)})`);
        spawnSync("sleep", ["5"]);
    }
    throw new Error("this computer was too busy for a check the whole time");
};

const FILL = `
const fs = require('node:fs'), crypto = require('node:crypto'); const { DatabaseSync } = require('node:sqlite');
for (let i = 0; i < 600; i++) { const dir = '/work/project/src/' + (i % 20); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(dir + '/file ' + i + '.txt', crypto.randomBytes(2000 + i)); }
fs.writeFileSync('/work/project/odd [name] $x.txt', 'odd'); fs.mkdirSync('/work/.intentic', { recursive: true });
fs.mkdirSync('/history/worktrees/a', { recursive: true }); for (let i = 0; i < 60; i++) fs.writeFileSync('/history/worktrees/a/' + i, crypto.randomBytes(3000));
const db = new DatabaseSync('/history/conversations.db'); db.exec('PRAGMA journal_mode=wal; CREATE TABLE said(id INTEGER PRIMARY KEY, text TEXT)');
const put = db.prepare('INSERT INTO said(text) VALUES (?)'); for (let i = 0; i < 5000; i++) put.run('message ' + i); db.close();`;

const prove = (): void => {
    for (const volume of [work, history]) {
        docker("volume", "create", volume);
    }
    docker("run", "-d", "--name", container, "-v", `${work}:/work`, "-v", `${history}:/history`, "--network", "none", "--stop-timeout", "1", "--entrypoint", "sleep", "--user", "0", args.image, "infinity");
    docker("exec", container, "node", "-e", FILL);

    // A repository as an ic from before generations left it: one snapshot, without a count of the workspace's files.
    const first = answer(run(args["old-ic"] ?? ic, "backup", slug, "--json"));
    proves("a first backup is taken", first.result === "done", String(first.snapshot));
    const old = snapshots()[0]!;

    // Forty-five days of it, taken by restic at the hours they say.
    restic(
        [
            "cd /tmp",
            ...Array.from({ length: 45 }, (_, day) => {
                const at = new Date(Date.now() - (45 - day) * 86_400_000).toISOString().slice(0, 19).replace("T", " ");
                return `echo ${String(day)} > /src/work/project/today.txt && restic backup --quiet --host ${slug} --tag intentic --tag daily --tag work-files=600 --time '${at}' /src/work /src/history >/dev/null`;
            }),
        ].join(" && "),
    );
    const second = answer(run(ic, "backup", slug, "--json"));
    const kept = snapshots();
    // restic runs in a container, so its days are UTC's.
    const utcToday = new Date().toISOString().slice(0, 10);
    const days = kept.map((one) => one.time.slice(0, 10)).sort();
    const ages = days.map((day) => Math.round((Date.parse(utcToday) - Date.parse(day)) / 86_400_000));
    proves("an older repository is backed up into as it is", second.result === "done" && !kept.some((one) => one.id === old.id), `${String(kept.length)} of 47 left`);
    proves("seven days and four weeks are kept", [0, 1, 2, 3, 4, 5, 6].every((age) => ages.includes(age)) && ages.some((age) => age >= 14) && kept.length <= 11, `days ago: ${ages.toReversed().join(", ")}`);
    proves("the listing names them", row().generations.length === kept.length, "");

    const well = checked();
    proves("a whole repository passes its check and its restore test", well.result === "done", well.found.join("; "));
    const { test } = row();
    proves("the database opened and files were compared", test.database === true && (test.compared ?? 0) > 0, `${String(test.files)} files, ${String(test.compared)} compared`);
    const left = docker("volume", "ls", "--format", "{{.Name}}").split("\n").filter((name) => name.includes("scratch") && name.includes(slug));
    proves("the scratch place is gone", left.length === 0, "");

    // The workspace is lost, and nobody notices.
    inside("mkdir /work/.kept && mv /work/project /history/worktrees/moved && rm -rf /work/.kept");
    const before = snapshots().map((one) => one.id);
    const shrunk = answer(run(ic, "backup", slug, "--json"));
    const after = snapshots().map((one) => one.id);
    proves("a backup without the workspace lets no good one go", shrunk.result === "done" && before.every((id) => after.includes(id)), `${String(before.length)} before, ${String(after.length)} after`);
    proves("and is said to be doubted", row().generations[0]?.doubt === "no-workspace", "");

    // Back out of it: what a generation holds, its files beside, and over the sandbox's own.
    const good = row().generations.find((one) => one.doubt === undefined)!;
    const holds = answer(run(ic, "backups", slug, "--snapshot", good.id, "--json"));
    proves("a generation says what it holds", holds.folders.includes("project") && holds.conversations === true, JSON.stringify(holds.folders));
    const folder = join(home, "out");
    const beside = run(ic, "backup-restore", slug, "--snapshot", good.id, "--to", folder, "--json");
    proves("a generation restores into a folder", answer(beside).result === "done" && statSync(join(folder, "src/work/project/today.txt")).isFile(), "");
    const over = run(ic, "backup-restore", slug, "--snapshot", good.id, "--into", slug, "--yes", "--json");
    proves("a generation restores over the sandbox", answer(over).result === "done" && inside("ls /work/project | wc -l").trim() !== "0", "");
    const again = answer(run(ic, "backup", slug, "--json"));
    proves("the next one is whole again and older ones age out", again.result === "done" && row().generations[0]?.doubt === undefined && snapshots().length <= 11, `${String(snapshots().length)} left`);

    if (args["old-ic"] !== undefined) {
        const listed = answer<unknown[]>(run(args["old-ic"], "backups", slug, "--json"));
        const oldOut = join(home, "old-out");
        const restored = run(args["old-ic"], "backup-restore", slug, "--snapshot", "latest", "--to", oldOut);
        proves("an older ic lists and restores them", listed.length === snapshots().length && restored.code === 0 && readdirSync(join(oldOut, "src/work")).length > 0, `${String(listed.length)} listed`);
    }

    // A copy outside.
    const place = join(home, "elsewhere");
    mkdirSync(place);
    run(ic, "backup-outside", place, "--synced", "--json");
    const copied = answer(run(ic, "backup", slug, "--outside", "--auto", "--json"));
    const index = JSON.parse(readFileSync(join(place, "intentic-backups", slug, "sandbox.json"), "utf8")) as { snapshot: string };
    proves("a copy goes outside and has an index", copied.result === "done" && index.snapshot === copied.snapshot && row().outside.at > 0, "");

    // The database is damaged before the backup is taken, so what it holds would not open.
    docker("exec", container, "node", "-e", "const fs=require('node:fs');for(const end of ['-wal','-shm'])fs.rmSync('/history/conversations.db'+end,{force:true});const f=fs.openSync('/history/conversations.db','r+');fs.writeSync(f,Buffer.alloc(60000,7),0,60000,8192);fs.closeSync(f)");
    run(ic, "backup", slug, "--json");
    const broken = checked();
    proves("a backup whose database does not open is reported", broken.result === "damaged" && row().test.result === "failed", String(row().test.said));

    // A pack is written over. Each check reads an eighth: within eight weeks one of them reads it.
    const pack = readdirSync(join(repo, "data"), { recursive: true, encoding: "utf8" }).map((name) => join(repo, "data", name)).filter((path) => statSync(path).isFile()).sort((a, b) => statSync(b).size - statSync(a).size)[0]!;
    cpSync(repo, `${repo}.whole`, { recursive: true });
    const bytes = readFileSync(pack);
    bytes.fill(0, 100, 200);
    rmSync(pack);
    writeFileSync(pack, bytes);
    let weeks = 0;
    do {
        weeks += 1;
        checked();
    } while (row().check.result !== "damaged" && weeks < 9);
    proves("a damaged pack is found by the weekly check", row().check.result === "damaged", `week ${String(weeks)}: ${String(row().check.said)}`);
};

try {
    prove();
} finally {
    if (!args.keep) {
        spawnSync("docker", ["rm", "-f", container]);
        spawnSync("docker", ["volume", "rm", "-f", work, history]);
        rmSync(home, { recursive: true, force: true });
    }
}
if (failed > 0) {
    console.error(`${String(failed)} did not hold`);
    process.exitCode = 1;
}
