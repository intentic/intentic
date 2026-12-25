import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCredentialOracle } from "./credential-files.js";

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
])("%s", (_what, path, write, answer) => {
    if (write !== undefined) {
        writeFileSync(join(root, path), write);
    }
    if (path.includes("/")) {
        writeFileSync(join(root, ".npmrc"), REGISTRY_ONLY);
    }
    expect(createCredentialOracle()(join(root, path))).toBe(answer);
    expect(createCredentialOracle(root)(path)).toBe(answer);
});

test("a home path is read under $HOME, as a shell expands it", () => {
    process.env["HOME"] = root;
    writeFileSync(join(root, ".npmrc"), TOKEN);
    expect(createCredentialOracle()("~/.npmrc")).toBe(true);
    writeFileSync(join(root, ".npmrc"), REGISTRY_ONLY);
    expect(createCredentialOracle()("$HOME/.npmrc")).toBe(false);
});

test("a directory, a path the shell has not finished with, one on another host and one with no tree to stand in are not guessed at", () => {
    mkdirSync(join(root, ".ssh"));
    const oracle = createCredentialOracle(root);
    for (const path of [".ssh", "/tmp/*/.env", "$CONFIG_DIR/.npmrc", "$(pwd)/.env", "/tmp/{a,b}/.env", "host:~/.ssh/id_rsa", "deploy@host:/home/deploy/.npmrc"]) {
        expect(oracle(path), path).toBeUndefined();
    }
    expect(createCredentialOracle()(".env")).toBeUndefined();
});
