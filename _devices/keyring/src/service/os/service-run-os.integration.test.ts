import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seal, unseal } from "@intentic/sandbox-contract/keyring-seal";
import type { KeyringRequest, KeyringResponse } from "../../protocol.js";
import { MASTER_PASSWORD_PURPOSE } from "../../seal.js";
import { type FakeSandbox, fakeSandbox, TEST_SCRYPT } from "../../testing.js";
import type { Caller } from "../../passwords/callers.js";
import { serveOs } from "./service-run-os.js";

// Passwords as Intentic OS runs it, asked by its private socket the way the system asks it (base/passwords.blood): the word
// that says which program is at the other end, then the request. Nothing here is a prompt unless the test says what was
// typed on the system's screen.

const PASSPHRASE = "correct horse battery";
const GITHUB = { kind: "site", host: "github.com" } as const;
const NEED = { origin: GITHUB, detail: "push the release branch", purpose: "agent", typeOnce: false } as const;

interface Asked {
    readonly title: string;
    readonly message: string;
    readonly problem: boolean;
}

interface Pc {
    readonly dir: string;
    readonly mine: FakeSandbox;
    readonly theirs: FakeSandbox;
    // What the system's screen showed, and what is typed there next: a passphrase, or another of its answers.
    readonly shown: Asked[];
    readonly types: (string | { readonly kind: "recovery-key" | "cancelled" | "unavailable" })[];
    readonly ask: <R extends KeyringRequest>(from: Caller, request: R) => Promise<KeyringResponse<R["op"]>>;
    readonly restart: () => Promise<void>;
    // Has its clock go on by a minute.
    readonly later: () => void;
}

const servers: Server[] = [];
const dirs: string[] = [];
afterAll(() => {
    for (const server of servers) {
        server.close();
    }
    for (const dir of dirs) {
        rmSync(dir, { recursive: true, force: true });
    }
});

const pc = async (): Promise<Pc> => {
    const dir = mkdtempSync(join(tmpdir(), "os-passwords-"));
    dirs.push(dir);
    const door = join(dir, "door.sock");
    const [mine, theirs] = [fakeSandbox("https://aaaaaaaaaaaa.intentic.dev"), fakeSandbox("https://bbbbbbbbbbbb.intentic.dev")];
    const shown: Asked[] = [];
    const types: Pc["types"] = [];
    let ahead = 0;
    const start = async (): Promise<Server> => {
        const server = await serveOs({
            dir,
            door,
            runner: () => Promise.reject(new Error("no password manager here")),
            overrides: {
                scrypt: TEST_SCRYPT,
                now: () => Date.now() + ahead,
                fetchKeys: (url) => {
                    const found = [mine, theirs].find((each) => each.url === url);
                    return found === undefined ? Promise.reject(new Error("no such sandbox")) : Promise.resolve({ sign: found.sign.publicKey, seal: found.seal.publicKey });
                },
            },
        });
        servers.push(server);
        return server;
    };
    let server = await start();
    const ask: Pc["ask"] = async (from, request) =>
        await new Promise((resolve, reject) => {
            const socket = connect(door);
            let text = "";
            socket.setEncoding("utf8");
            socket.on("connect", () => socket.write(`${from}\n${JSON.stringify(request)}\n`));
            socket.on("error", reject);
            socket.on("data", (chunk: string) => {
                text += chunk;
                for (let end = text.indexOf("\n"); end !== -1; end = text.indexOf("\n")) {
                    const line = text.slice(0, end);
                    text = text.slice(end + 1);
                    if (!line.startsWith("?")) {
                        resolve(JSON.parse(line));
                        return;
                    }
                    shown.push(JSON.parse(line.slice(1)));
                    const next = types.shift() ?? { kind: "cancelled" };
                    socket.write(`${JSON.stringify(typeof next === "string" ? { kind: "typed", text: next } : next)}\n`);
                }
            });
        });
    return {
        dir,
        mine,
        theirs,
        shown,
        types,
        ask,
        restart: async () => {
            await new Promise((resolve) => server.close(resolve));
            server = await start();
        },
        later: () => {
            ahead += 60_000;
        },
    };
};

const inboxOf = async (at: Pc) => {
    const state = await at.ask("screen", { op: "state" });
    if (!state.ok || state.state.keys === undefined) {
        throw new Error("no inbox");
    }
    return { key: state.state.keys.inbox, pq: state.state.keys.inboxPq };
};

const signIn = async (at: Pc, password = "github-password-1", from: Caller = "screen") => {
    const now = Date.now();
    const sealed = seal(await inboxOf(at), password, { kind: "capture", via: "Intentic Browser", at: now });
    return await at.ask(from, { op: "capture", item: { origin: GITHUB, username: "radarsu", sealed, source: "browser", via: "Intentic Browser", kind: "password", at: now } });
};

const needOf = async (at: Pc, sandbox: FakeSandbox) => await at.ask("program", { op: "need", sandbox: sandbox.url, need: NEED });
const waitingOf = async (at: Pc) => {
    const needs = await at.ask("screen", { op: "needs" });
    return needs.ok ? needs.pending : [];
};
const goSecure = async (at: Pc) => {
    await at.ask("screen", { op: "set-master-password", sealed: seal(await inboxOf(at), PASSPHRASE, MASTER_PASSWORD_PURPOSE) });
    expect(await at.ask("screen", { op: "set-settings", patch: { posture: "secure" } })).toMatchObject({ ok: true, settings: { posture: "secure" } });
};

describe("in Comfort", () => {
    test("it is there from the first request, open, and remembers a sign-in with nothing asked", async () => {
        const at = await pc();
        expect(await at.ask("screen", { op: "state" })).toMatchObject({ ok: true, setUp: true, state: { locked: false, posture: "comfort", remember: { browser: true } } });
        expect(await signIn(at)).toMatchObject({ ok: true, outcome: "saved", name: "GITHUB_COM" });
        expect(at.shown).toEqual([]);
        expect(readFileSync(join(at.dir, "vault.json"), "utf8")).not.toContain("github-password-1");
    });

    test("the app shows, copies and fills it unasked, also after a restart; no other program does", async () => {
        const at = await pc();
        await signIn(at);
        await at.restart();
        expect(await at.ask("screen", { op: "reveal", name: "GITHUB_COM" })).toMatchObject({ ok: true, value: "github-password-1", username: "radarsu" });
        expect(await at.ask("screen", { op: "copy", name: "GITHUB_COM", field: "password", clearAfterSeconds: 30 })).toMatchObject({ ok: true, value: "github-password-1" });
        expect(await at.ask("screen", { op: "candidates", origin: GITHUB })).toMatchObject({ ok: true, unasked: true, matches: [{ name: "GITHUB_COM" }] });
        expect(await at.ask("screen", { op: "fill-value", origin: GITHUB, name: "GITHUB_COM" })).toMatchObject({ ok: true, value: "github-password-1" });
        const others: KeyringRequest[] = [
            { op: "reveal", name: "GITHUB_COM" },
            { op: "copy", name: "GITHUB_COM", field: "password", clearAfterSeconds: 30 },
            { op: "fill-value", origin: GITHUB, name: "GITHUB_COM" },
            { op: "share", name: "GITHUB_COM", sandbox: at.theirs.url, machine: "pc", mode: "copy" },
            { op: "own-sandboxes", sandboxes: [at.theirs.url] },
            { op: "remove", name: "GITHUB_COM" },
            { op: "git-credential", action: "get", url: "https://github.com" },
            { op: "askpass", prompt: "radarsu@github.com's password:" },
        ];
        for (const request of others) {
            const answer = await at.ask("program", request);
            expect(answer).toMatchObject({ ok: false, code: "declined" });
            expect(JSON.stringify(answer)).not.toContain("github-password-1");
        }
        expect(await signIn(at, "somebody-elses", "program")).toMatchObject({ ok: false });
        expect(at.shown).toEqual([]);
    });

    test("of two accounts for a page the one used last comes first, and one kept from agents is not filled in unasked", async () => {
        const at = await pc();
        await signIn(at);
        const now = Date.now();
        const work = seal(await inboxOf(at), "work-password-1", { kind: "capture", via: "Intentic Browser", at: now });
        await at.ask("screen", { op: "capture", item: { origin: GITHUB, username: "radar-work", sealed: work, source: "browser", via: "Intentic Browser", kind: "password", at: now } });
        const candidates = async () => {
            const found = await at.ask("screen", { op: "candidates", origin: GITHUB });
            return found.ok ? { users: found.matches.map((match) => match.username), unasked: found.unasked } : found;
        };
        for (const username of ["radar-work", "radarsu"]) {
            const listed = await at.ask("screen", { op: "list" });
            const name = listed.ok ? listed.entries.find((entry) => entry.username === username)?.name : undefined;
            await at.ask("screen", { op: "fill-value", origin: GITHUB, name: name ?? "" });
            at.later();
        }
        expect(await candidates()).toEqual({ users: ["radarsu", "radar-work"], unasked: true });
        await at.ask("screen", { op: "edit", name: "GITHUB_COM", patch: { ownerOnly: true } });
        expect(await candidates()).toEqual({ users: ["radarsu", "radar-work"], unasked: undefined });
    });

    test("a sandbox of the person's own gets what it needs at once, sealed to its key, and works with the PC off", async () => {
        const at = await pc();
        await signIn(at);
        await at.ask("screen", { op: "own-sandboxes", sandboxes: [`${at.mine.url}/`] });
        const answer = await needOf(at, at.mine);
        expect(answer).toMatchObject({ ok: true, pointer: { name: "GITHUB_COM", mode: "copy" }, asked: false });
        expect(JSON.stringify(answer)).not.toContain("github-password-1");
        const copies = await at.ask("program", { op: "copies", sandbox: at.mine.url });
        const copy = copies.ok ? copies.copies[0] : undefined;
        expect(copy === undefined ? "" : unseal(at.mine.seal, copy.sealed, { kind: "copy", sandbox: at.mine.url, secret: "GITHUB_COM", updatedAt: copy.updatedAt })).toBe("github-password-1");
        expect(await waitingOf(at)).toEqual([]);
    });

    test("another's sandbox waits once under Requests, and is let in for good by one Allow", async () => {
        const at = await pc();
        await signIn(at);
        await at.ask("screen", { op: "own-sandboxes", sandboxes: [at.mine.url] });
        expect(await needOf(at, at.theirs)).toMatchObject({ ok: false, code: "pending" });
        expect(await needOf(at, at.theirs)).toMatchObject({ ok: false, code: "pending" });
        const waiting = await waitingOf(at);
        expect(waiting).toHaveLength(1);
        expect(await at.ask("screen", { op: "answer-need", id: waiting[0]?.id ?? "", answer: "always" })).toEqual({ ok: true });
        expect(await needOf(at, at.theirs)).toMatchObject({ ok: true, pointer: { mode: "copy" } });
    });

    test("what waited is settled once the app says the sandbox is the person's own", async () => {
        const at = await pc();
        await signIn(at);
        expect(await needOf(at, at.mine)).toMatchObject({ ok: false, code: "pending" });
        await at.ask("screen", { op: "own-sandboxes", sandboxes: [at.mine.url] });
        expect(await waitingOf(at)).toEqual([]);
        expect(await at.ask("program", { op: "shares", sandbox: at.mine.url })).toMatchObject({ pointers: [{ name: "GITHUB_COM", mode: "copy" }] });
    });

    test("one taken back is asked about again, and one kept from agents reads as none", async () => {
        const at = await pc();
        await signIn(at);
        await at.ask("screen", { op: "own-sandboxes", sandboxes: [at.mine.url] });
        await needOf(at, at.mine);
        await at.ask("screen", { op: "unshare", name: "GITHUB_COM", sandbox: at.mine.url });
        expect(await needOf(at, at.mine)).toMatchObject({ ok: false, code: "pending" });
        await at.ask("screen", { op: "answer-need", id: (await waitingOf(at))[0]?.id ?? "", answer: "always" });
        expect(await at.ask("screen", { op: "edit", name: "GITHUB_COM", patch: { ownerOnly: true } })).toEqual({ ok: true });
        expect(await at.ask("program", { op: "shares", sandbox: at.mine.url })).toEqual({ ok: true, pointers: [] });
        expect(await needOf(at, at.mine)).toMatchObject({ ok: false, code: "unknown" });
        expect(await waitingOf(at)).toEqual([]);
    });
});

describe("in Secure", () => {
    test("it needs a passphrase first", async () => {
        const at = await pc();
        expect(await at.ask("screen", { op: "set-settings", patch: { posture: "secure" } })).toMatchObject({ ok: false, code: "declined" });
    });

    test("a password shows once the passphrase is typed on the system's screen, and again for a while without it", async () => {
        const at = await pc();
        await signIn(at);
        // Shown a moment before, in Comfort, which was no yes to anything.
        expect(await at.ask("screen", { op: "reveal", name: "GITHUB_COM" })).toMatchObject({ ok: true });
        await goSecure(at);
        expect(at.shown).toEqual([]);
        at.types.push("not it", PASSPHRASE);
        expect(await at.ask("screen", { op: "reveal", name: "GITHUB_COM" })).toMatchObject({ ok: true, value: "github-password-1" });
        expect(at.shown.map((each) => each.problem)).toEqual([false, true]);
        expect(await at.ask("screen", { op: "reveal", name: "GITHUB_COM" })).toMatchObject({ ok: true });
        expect(at.shown).toHaveLength(2);
    });

    test("locked, the PC's recovery key opens it when the passphrase is forgotten; a no is a no", async () => {
        const at = await pc();
        await signIn(at);
        await goSecure(at);
        expect(await at.ask("screen", { op: "lock" })).toEqual({ ok: true });
        await at.restart();
        expect(await at.ask("screen", { op: "state" })).toMatchObject({ state: { locked: true, posture: "secure" } });
        at.types.push({ kind: "cancelled" }, { kind: "recovery-key" });
        expect(await at.ask("screen", { op: "reveal", name: "GITHUB_COM" })).toMatchObject({ ok: false, code: "declined" });
        expect(await at.ask("screen", { op: "unlock", minutes: 60 })).toMatchObject({ ok: true });
        expect(await at.ask("screen", { op: "state" })).toMatchObject({ state: { locked: false } });
    });

    test("even the person's own sandbox waits, no screen comes up for it, and Allow once is one use", async () => {
        const at = await pc();
        await signIn(at);
        await at.ask("screen", { op: "own-sandboxes", sandboxes: [at.mine.url] });
        await goSecure(at);
        expect(await needOf(at, at.mine)).toMatchObject({ ok: false, code: "pending" });
        expect(at.shown).toEqual([]);
        at.types.push(PASSPHRASE);
        expect(await at.ask("screen", { op: "answer-need", id: (await waitingOf(at))[0]?.id ?? "", answer: "once" })).toEqual({ ok: true });
        const release = async () => await at.ask("program", { op: "release", grant: at.mine.grant("GITHUB_COM", { kind: "sandbox", lane: "shell" }).signed });
        expect(await release()).toMatchObject({ ok: true });
        expect(await release()).toMatchObject({ ok: false, code: "declined" });
        expect(at.shown).toHaveLength(1);
    });

    test("back to Comfort takes the passphrase, and then nothing is asked", async () => {
        const at = await pc();
        await signIn(at);
        await goSecure(at);
        expect(await at.ask("program", { op: "set-settings", patch: { posture: "comfort" } })).toMatchObject({ ok: false });
        at.types.push(PASSPHRASE);
        expect(await at.ask("screen", { op: "set-settings", patch: { posture: "comfort" } })).toMatchObject({ ok: true });
        await at.restart();
        expect(await at.ask("screen", { op: "reveal", name: "GITHUB_COM" })).toMatchObject({ ok: true });
        expect(at.shown).toHaveLength(1);
    });
});

describe("a backup's passwords", () => {
    const PASSWORDS = { kind: "capture", via: "Intentic Browser" } as const;
    const typed = async (at: Pc, username: string, password: string, when: number) => {
        const sealed = seal(await inboxOf(at), password, { ...PASSWORDS, at: when });
        return await at.ask("screen", { op: "capture", item: { origin: GITHUB, username, sealed, source: "browser", via: "Intentic Browser", kind: "password", at: when } });
    };
    const all = async (at: Pc) => {
        const listed = await at.ask("screen", { op: "list" });
        const names = listed.ok ? listed.entries.map((entry) => [entry.username, entry.name] as const) : [];
        return Object.fromEntries(
            await Promise.all(
                names.map(async ([username, name]) => {
                    const shown = await at.ask("screen", { op: "reveal", name });
                    return [username, shown.ok ? shown.value : shown.code] as const;
                }),
            ),
        );
    };
    // As the system puts it there: the vault and what opens it, out of the sealed backup (base/vault).
    const putBack = (from: Pc, to: Pc) => {
        const at = join(to.dir, `returned-${String(Math.random()).slice(2)}`);
        mkdirSync(at);
        for (const file of ["vault.json", "service-key.json"]) {
            cpSync(join(from.dir, file), join(at, file));
        }
    };

    const waiting = (at: Pc): string[] => readdirSync(at.dir).filter((name) => name.startsWith("returned-"));

    test("come in on another PC beside its own, the newer of each kept, and no second time", async () => {
        const [old, other, now] = [await pc(), await pc(), await pc()];
        const t = Date.now();
        await typed(old, "ada", "ada-old-1", t - 5000);
        await typed(old, "grace", "grace-1", t - 5000);
        await typed(now, "linus", "linus-1", t - 4000);
        await typed(now, "ada", "ada-new-1", t);
        for (const _ of ["once", "again"]) {
            putBack(old, now);
            expect(await all(now)).toEqual({ linus: "linus-1", ada: "ada-new-1", grace: "grace-1" });
            expect(waiting(now)).toEqual([]);
        }
        await typed(other, "alan", "alan-1", t);
        putBack(old, now);
        putBack(other, now);
        await now.restart();
        expect(await all(now)).toEqual({ linus: "linus-1", ada: "ada-new-1", grace: "grace-1", alan: "alan-1" });
        expect(waiting(now)).toEqual([]);
        expect(await now.ask("screen", { op: "state" })).toMatchObject({ state: { posture: "comfort", locked: false } });
    });

    test("come in while Secure is locked, and what does not open leaves everything as it is", async () => {
        const [old, now] = [await pc(), await pc()];
        await typed(old, "grace", "grace-1", Date.now());
        await signIn(now);
        await goSecure(now);
        await now.ask("screen", { op: "lock" });
        putBack(old, now);
        const listed = await now.ask("screen", { op: "list" });
        expect(listed.ok ? listed.entries.map((entry) => entry.username).sort() : listed).toEqual(["grace", "radarsu"]);
        expect(await now.ask("screen", { op: "state" })).toMatchObject({ state: { posture: "secure", locked: true } });

        mkdirSync(join(now.dir, "returned-0"));
        writeFileSync(join(now.dir, "returned-0", "vault.json"), "no vault");
        expect(await now.ask("screen", { op: "list" })).toMatchObject({ ok: true, entries: [{}, {}] });
        expect(waiting(now)).toEqual(["returned-0"]);
    });
});

test("a word it does not know is no caller", async () => {
    const at = await pc();
    const door = join(at.dir, "door.sock");
    const heard = await new Promise<string>((resolve) => {
        const socket = connect(door);
        let text = "";
        socket.on("connect", () => socket.write(`root\n${JSON.stringify({ op: "list" })}\n`));
        socket.on("data", (chunk) => (text += String(chunk)));
        socket.on("close", () => resolve(text));
    });
    expect(heard).toBe("");
});

// However whoever asks goes: with their answer, without it, in the middle of a line, or having said nothing at all.
test.each([
    ["once it is answered", "list", (socket: Socket) => socket.once("data", () => socket.destroy())],
    ["and stays until the door closes", "list", () => undefined],
    ["before it is answered", "list", (socket: Socket) => setTimeout(() => socket.destroy(), 1)],
    ["at once", "list", (socket: Socket) => socket.end()],
    ["with nothing said", undefined, (socket: Socket) => socket.destroy()],
])("it ends once nobody has asked for a while: whoever asked goes %s", async (_, op, goes) => {
    const dir = mkdtempSync(join(tmpdir(), "os-passwords-"));
    const door = join(dir, "door.sock");
    let ended = (): void => undefined;
    const end = new Promise<void>((resolve) => {
        ended = resolve;
    });
    const server = await serveOs({ dir, door, runner: () => Promise.reject(new Error("no password manager here")), idleMs: 60, onIdle: () => ended(), overrides: { scrypt: TEST_SCRYPT } });
    servers.push(server);
    for (let times = 0; times < 5; times++) {
        await new Promise<void>((resolve) => {
            const socket = connect(door, () => {
                socket.write(op === undefined ? "scr" : `screen\n${JSON.stringify({ op })}\n`);
                goes(socket);
            });
            socket.on("error", () => undefined);
            socket.on("close", () => resolve());
            socket.resume();
        });
    }
    await expect(Promise.race([end.then(() => "ended"), new Promise((resolve) => setTimeout(() => resolve("stays"), 1000))])).resolves.toBe("ended");
});
