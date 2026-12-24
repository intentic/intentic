import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requires } from "@intentic/testing/requires";
import { createIcServe, type IcServe, startIcServe } from "./ic-serve.js";

/* The client over a real child: a script that speaks ic's serve protocol, and one that refuses it as clap does in an ic
   from before the verb, which has already ended by the time its client listens. */

const posix = requires(process.platform !== "win32", "POSIX shell scripts");

let dir: string;
beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "intentic-ic-serve-"));
});
afterAll(async () => await rm(dir, { recursive: true, force: true }));

const over = async (name: string, script: string, log: (line: string) => void): Promise<IcServe> => {
    const path = join(dir, name);
    await writeFile(path, `#!/bin/sh\n${script}\n`);
    await chmod(path, 0o755);
    return createIcServe({ file: async () => ({ path, signature: name }), start: startIcServe, log });
};
const SWAPS = ["sandbox", "swaps", "--json"];

test.skipIf(!posix.runs)(posix.title("an ic that serves answers from one process, and one from before `serve` is given up, said once"), async () => {
    const logs: string[] = [];
    const answer = '{"id":%s,"code":0,"stdout":"%s","stderr":"","output":"[]"}\\n';
    const serving = await over("serving", `printf '{"serve":1,"verbs":[["sandbox","swaps","--json"]]}\\n'\nid=0\nwhile read -r _; do id=$((id+1)); printf '${answer}' $id $$; done`, (line) => logs.push(line));
    const first = await serving.ask(SWAPS, 15_000);
    expect(first).toMatchObject({ code: 0, output: "[]" });
    expect(await serving.ask(SWAPS, 15_000)).toEqual(first);
    serving.stop();
    expect(logs).toEqual([]);

    const old = await over("old", "echo \"error: unrecognized subcommand 'serve'\" >&2\nexit 2", (line) => logs.push(line));
    expect(await old.ask(SWAPS, 15_000)).toBeUndefined();
    expect(await old.ask(SWAPS, 15_000)).toBeUndefined();
    expect(logs).toEqual([expect.stringContaining("does not serve")]);
});
