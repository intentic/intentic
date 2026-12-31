import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SAFETY_POLICY } from "@intentic/sandbox-contract/policy/safety-policy";
import { unstubbed } from "@intentic/testing";
import { consultWith, createCommandGuard, vendorSubject } from "./command-guard.js";
import { createCredentialOracle } from "./credential-files.js";
import { NO_TAINT } from "./turn-taint.js";

// Oracle answers about real files it writes to disk. `false` is the only answer that removes a permission card;
// anything uncertain must come back `undefined`.

const TOKEN = "//registry.npmjs.org/:_authToken=npm_wCq3nTvR8xLm2ZbKp7HdJyE4sUaF6gN0iQ1t\n";
const REGISTRY_ONLY = "registry=https://registry.npmjs.org/\nengine-strict=true\n";

let root: string;
let home: string | undefined;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "credential-files-"));
    home = process.env["HOME"];
});

afterEach(() => {
    // The oracle expands home from $HOME, as a shell would, which is how the `~` cases below get a directory they own.
    if (home === undefined) {
        delete process.env["HOME"];
        return;
    }
    process.env["HOME"] = home;
});

// `false` removes the card; `undefined` leaves the class where the classifier's pattern put it.
test.each<[what: string, path: string, write: string | Buffer | undefined, answer: boolean | undefined]>([
    ["a credential-shaped file with nothing in it", ".npmrc", REGISTRY_ONLY, false],
    ["a file that is not there", ".env", undefined, false],
    ["a file under a parent that is a file", ".npmrc/.env", undefined, false],
    ["a file that holds a credential", ".npmrc", TOKEN, true],
    // A DER key is unreadable, never "nothing in here".
    ["a file that is not text", "id_rsa", Buffer.from([0x30, 0x82, 0x00, 0x04, 0xa1]), undefined],
    ["a file too large to be one of these", ".env", "PORT=3000\n".repeat(40_000), undefined],
])("%s", async (_what, path, write, answer) => {
    if (write !== undefined) {
        writeFileSync(join(root, path), write);
    }
    if (path.includes("/")) {
        writeFileSync(join(root, ".npmrc"), REGISTRY_ONLY);
    }
    expect(await createCredentialOracle()(join(root, path))).toBe(answer);
    expect(await createCredentialOracle(root)(path)).toBe(answer);
});

test("a home path is read under $HOME, as a shell expands it", async () => {
    process.env["HOME"] = root;
    writeFileSync(join(root, ".npmrc"), TOKEN);
    expect(await createCredentialOracle()("~/.npmrc")).toBe(true);
    writeFileSync(join(root, ".npmrc"), REGISTRY_ONLY);
    expect(await createCredentialOracle()("$HOME/.npmrc")).toBe(false);
});

test("a directory, a path the shell has not finished with, one on another host and one with no tree to stand in are not guessed at", async () => {
    mkdirSync(join(root, ".ssh"));
    const oracle = createCredentialOracle(root);
    for (const path of [".ssh", "/tmp/*/.env", "$CONFIG_DIR/.npmrc", "$(pwd)/.env", "/tmp/{a,b}/.env", "host:~/.ssh/id_rsa", "deploy@host:/home/deploy/.npmrc"]) {
        expect(await oracle(path), path).toBeUndefined();
    }
    expect(await createCredentialOracle()(".env")).toBeUndefined();
});

// Read against the turn's folder, a file only the command's own has reads as absent, so nobody looked at the command.
test("the command gate looks for the file in the folder the command runs in", async () => {
    const moved = join(root, "moved");
    mkdirSync(moved);
    writeFileSync(join(moved, ".npmrc"), TOKEN);
    const gate = createCommandGuard({
        cwd: root,
        policy: DEFAULT_SAFETY_POLICY,
        judging: "on",
        unattended: false,
        cards: unstubbed("cards", {}),
        signal: new AbortController().signal,
        taint: NO_TAINT,
        judge: async () => ({ decision: "refuse", sentence: "Prints a token." }),
    });
    const ran = async (cwd?: string) => (await consultWith(gate, "cat .npmrc", vendorSubject("Bash"), () => {}, { cwd })).allow;
    expect([await ran(), await ran(moved)]).toEqual([true, false]);
});
