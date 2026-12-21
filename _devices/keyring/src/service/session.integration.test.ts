import { randomBytes } from "node:crypto";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withTimeout } from "@intentic/base/async";
import { keyringPaths } from "../address.js";
import { type PassphraseNotice, WRONG_PROOF } from "../consent/consent.js";
import { KEYRING_RESPONSES, type KeyringRequest } from "../protocol.js";
import type { KeyringHandler } from "../server.js";
import { keyringHarness } from "../testing.js";
import { clearingClipboard } from "../typing/clipboard.js";
import { noTypist } from "../typing/typist.js";
import { type ProofVerdict, serveDoor } from "./channel.js";
import { type Challenge, HelperCallSchema, type Proof } from "./door.js";
import { carryRequest } from "./carry.js";
import { answerCall, type Desktop, type DesktopWatch, type Hands, keepProving, proofFor } from "./helper.js";
import { LineSocket } from "./lines.js";
import { ProofGate } from "./proof-gate.js";
import { HelperLink, NO_SESSION, remoteChoicePrompt, remoteClipboard, remoteHello, remotePassphrasePrompt, remoteTypist, remoteValuePrompt } from "./remote.js";
import { provenBy } from "./service-run.js";

/* The Linux door (a unix socket), a helper let in before setup to enrol Windows Hello, and the type-once box and the
   choice dialog carried from the service to the helper. The helper's hands are fakes; nothing here shows a dialog. */

const RECOVERY = "01234-56789-ABCDE-FGHJK-MNPQR-STVWX";

const hands: Hands = {
    hello: {
        available: () => Promise.resolve(true),
        enrol: () => Promise.resolve({ ok: true, value: { signature: Buffer.from("signed"), publicKey: "AAAA" } }),
        sign: () => Promise.resolve({ ok: true, value: Buffer.from("signed") }),
        verify: () => Promise.resolve({ ok: true, value: true }),
    },
    // A person typing the recovery key in lower case, with spaces.
    passphrase: () => Promise.resolve({ kind: "answered", passphrase: RECOVERY.toLowerCase().replaceAll("-", " ") }),
    value: (notice) => Promise.resolve({ kind: "answered", value: "s3cret", remember: notice.remember, username: "ada" }),
    // A person pressing the last button offered.
    choose: (notice) => Promise.resolve({ kind: "chosen", id: notice.choices.at(-1)?.id ?? "" }),
    typist: noTypist("no typing in this test"),
};

let dir: string;
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "door-"));
});
afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

test("the Linux door is a unix socket made 0600, answering a request that brings the token", async () => {
    const path = join(dir, "door.sock");
    const token = randomBytes(32).toString("base64url");
    const { server, port } = await serveDoor(
        { handler: keyringHarness([]).keyring, link: new HelperLink(), token, challenge: () => Promise.resolve({ method: "unset" }), proven: () => Promise.resolve(false), log: () => undefined },
        { kind: "unix", path },
    );
    try {
        expect(port).toBeUndefined();
        expect((await stat(path)).mode & 0o777).toBe(0o600);
        const socket = connect(path);
        await new Promise<void>((resolve) => socket.once("connect", resolve));
        const lines = new LineSocket(socket);
        lines.send({ door: token, as: "request" });
        lines.send({ op: "state" });
        expect(await lines.nextOf(KEYRING_RESPONSES.state, 5000)).toMatchObject({ ok: true, setUp: false });
    } finally {
        server.close();
    }
});

test("before setup a helper is let in unproven, enrols Hello for the service, and shows the type-once box and the choice dialog", async () => {
    const path = join(dir, "door.sock");
    const token = randomBytes(32).toString("base64url");
    const link = new HelperLink();
    const { server } = await serveDoor(
        {
            handler: keyringHarness([]).keyring,
            link,
            token,
            challenge: () => Promise.resolve({ method: "unset" }),
            proven: (challenge, proof) => Promise.resolve(challenge.method === "unset" && proof.method === "unset"),
            log: () => undefined,
        },
        { kind: "unix", path },
    );
    try {
        const socket = connect(path);
        await new Promise<void>((resolve) => socket.once("connect", resolve));
        const helper = new LineSocket(socket);
        helper.send({ door: token, as: "helper" });
        const challenge = JSON.parse((await helper.next(5000)) ?? "{}");
        helper.send(await proofFor(challenge, hands));
        expect(await helper.next(5000)).toBe(JSON.stringify({ ok: true }));
        void (async () => {
            for (;;) {
                const call = await helper.nextOf(HelperCallSchema, 5000);
                if (call === undefined) {
                    return;
                }
                helper.send({ id: call.id, reply: await answerCall(hands, call) });
            }
        })();
        const hello = remoteHello(link, () => Promise.resolve(undefined));
        expect(await hello.available()).toBe(true);
        const enrolled = await hello.enrol("intentic-keyring", "Y2hhbGxlbmdl", { title: "Set up Passwords", message: "m" });
        expect(enrolled).toEqual({ ok: true, value: { signature: Buffer.from("signed"), publicKey: "AAAA" } });
        expect(await remoteValuePrompt(link)({ title: "Save", message: "m", remember: true, username: {} })).toEqual({ kind: "answered", value: "s3cret", remember: true, username: "ada" });
        const choices = [
            { id: "once", label: "Allow once" },
            { id: "deny", label: "Deny" },
        ];
        expect(await remoteChoicePrompt(link)({ title: "Let it sign in?", message: "m", choices })).toEqual({ kind: "chosen", id: "deny" });
        // The recovery key comes back as the vault was wrapped with it, however it was typed.
        expect(await remotePassphrasePrompt(link)({ title: "Unlock", message: "m" })).toEqual({ kind: "answered", passphrase: RECOVERY });
        helper.end();
    } finally {
        server.close();
    }
});

// A state read asks whether Hello could be added, and a prompt holds the helper's one line until the person answers it:
// waiting its turn there left the desktop app reading Passwords as not answering (2026-11-18).
test("a cached Hello check answers at once while a prompt holds the helper's line", async () => {
    const path = join(dir, "door.sock");
    const token = randomBytes(32).toString("base64url");
    const link = new HelperLink();
    let answer: (() => void) | undefined;
    const slowHands: Hands = {
        ...hands,
        passphrase: async () => {
            await new Promise<void>((resolve) => {
                answer = resolve;
            });
            return { kind: "cancelled" };
        },
    };
    const { server } = await serveDoor(
        {
            handler: keyringHarness([]).keyring,
            link,
            token,
            challenge: () => Promise.resolve({ method: "unset" }),
            proven: (challenge, proof) => Promise.resolve(challenge.method === "unset" && proof.method === "unset"),
            log: () => undefined,
        },
        { kind: "unix", path },
    );
    try {
        const socket = connect(path);
        await new Promise<void>((resolve) => socket.once("connect", resolve));
        const helper = new LineSocket(socket);
        helper.send({ door: token, as: "helper" });
        helper.send(await proofFor(JSON.parse((await helper.next(5000)) ?? "{}"), slowHands));
        expect(await helper.next(5000)).toBe(JSON.stringify({ ok: true }));
        void (async () => {
            for (;;) {
                const call = await helper.nextOf(HelperCallSchema, 5000);
                if (call === undefined) {
                    return;
                }
                helper.send({ id: call.id, reply: await answerCall(slowHands, call) });
            }
        })();
        const hello = remoteHello(link, () => Promise.resolve(undefined));
        // Nothing known yet: no Hello to add, said at once, and the helper asked behind it.
        expect(await hello.available({ cached: true })).toBe(false);
        for (let tries = 0; tries < 100 && !(await hello.available({ cached: true })); tries += 1) {
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const prompt = remotePassphrasePrompt(link)({ title: "Unlock", message: "m" });
        await new Promise((resolve) => setTimeout(resolve, 50));
        const began = Date.now();
        expect(await hello.available({ cached: true })).toBe(true);
        expect(Date.now() - began).toBeLessThan(500);
        answer?.();
        expect(await prompt).toEqual({ kind: "cancelled" });
        helper.end();
    } finally {
        server.close();
    }
});

// Copy under the service (2026-12-04): the service's typist had no clipboard, so Copy always said it could not reach one.
test("Copy goes through the door to the helper, which puts the value on its session's clipboard and clears it there", async () => {
    const path = join(dir, "door.sock");
    const token = randomBytes(32).toString("base64url");
    const link = new HelperLink();
    const session = { held: "" };
    const waits: { readonly ms: number; readonly end: () => void }[] = [];
    const copyingHands: Hands = {
        ...hands,
        typist: {
            ...noTypist("no typing in this test"),
            clipboard: clearingClipboard(
                {
                    write: (value) => {
                        session.held = value;
                        return Promise.resolve({ ok: true });
                    },
                    clearIf: (value) => {
                        session.held = session.held === value ? "" : session.held;
                        return Promise.resolve();
                    },
                },
                (ms) => new Promise((resolve) => waits.push({ ms, end: resolve })),
            ),
        },
    };
    // Nobody signed in: Copy says so at once rather than that the computer has no clipboard.
    expect(await remoteClipboard(link).copy("hunter2", 30)).toEqual({ ok: false, reason: "Nobody is signed in to copy for." });
    const { server } = await serveDoor(
        {
            handler: keyringHarness([]).keyring,
            link,
            token,
            challenge: () => Promise.resolve({ method: "unset" }),
            proven: (challenge, proof) => Promise.resolve(challenge.method === "unset" && proof.method === "unset"),
            log: () => undefined,
        },
        { kind: "unix", path },
    );
    try {
        const socket = connect(path);
        await new Promise<void>((resolve) => socket.once("connect", resolve));
        const helper = new LineSocket(socket);
        helper.send({ door: token, as: "helper" });
        helper.send(await proofFor(JSON.parse((await helper.next(5000)) ?? "{}"), copyingHands));
        expect(await helper.next(5000)).toBe(JSON.stringify({ ok: true }));
        const calls: unknown[] = [];
        void (async () => {
            for (;;) {
                const call = await helper.nextOf(HelperCallSchema, 5000);
                if (call === undefined) {
                    return;
                }
                calls.push(call);
                helper.send({ id: call.id, reply: await answerCall(copyingHands, call) });
            }
        })();
        // The service's typist (service-run.ts) is the one that copies.
        const clipboard = remoteTypist(link).clipboard;
        expect(await clipboard?.copy("hunter2", 30)).toEqual({ ok: true });
        expect(calls).toEqual([{ id: expect.any(Number), call: "clipboard", value: "hunter2", clearAfterSeconds: 30 }]);
        expect(session.held).toBe("hunter2");
        // The helper keeps the time: nothing more crosses the door for the clear.
        expect(waits.map((wait) => wait.ms)).toEqual([30_000]);
        waits[0]?.end();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(session.held).toBe("");
        expect(calls).toHaveLength(1);
        helper.end();
    } finally {
        server.close();
    }
});

test("a helper with no clipboard says so, and Copy passes that on", async () => {
    expect(await answerCall(hands, { id: 1, call: "clipboard", value: "hunter2", clearAfterSeconds: 30 })).toEqual({ ok: false, reason: "This session has no clipboard Passwords can reach." });
});

test("once a Hello key is pinned, a helper cannot enrol another", async () => {
    const link = new HelperLink();
    const enrolled = await remoteHello(link, () => Promise.resolve({ credential: "c", publicKey: "k" })).enrol("c", "Y2hhbGxlbmdl", { title: "t", message: "m" });
    expect(enrolled).toMatchObject({ ok: false });
});

test("a helper proves itself as each challenge asks", async () => {
    expect(await proofFor({ method: "polkit" }, hands, { pid: 4242 })).toEqual({ method: "polkit", pid: 4242 });
    expect(await proofFor({ method: "unset" }, hands)).toEqual({ method: "unset" });
    expect(await proofFor({ method: "passphrase" }, hands)).toEqual({ method: "passphrase", passphrase: RECOVERY });
    expect(await proofFor({ method: "hello", credential: "c", challenge: "x" }, hands)).toEqual({ method: "hello", signature: Buffer.from("signed").toString("base64") });
});

test("an unproven helper is let in only while no vault exists, and only to an `unset` challenge", async () => {
    const files = keyringPaths(dir, "linux");
    const run = { proven: () => Promise.resolve(false) };
    expect(await provenBy(run, files, { method: "unset" }, { method: "unset" })).toBe(true);
    expect(await provenBy(run, files, { method: "polkit" }, { method: "unset" })).toBe(false);
    expect(await provenBy(run, files, { method: "polkit" }, { method: "declined" })).toBe(false);
});

/* THE HELPER'S PROOF, over and over (keepProving): a recovery key that did not open the vault asked for again at once,
   saying so; and a helper turned down that looks again, asking nobody, when the service behind the door restarts (a
   reset), so setup finds it there to enrol Windows Hello. */

const eventually = async (check: () => boolean, deadlineMs = 5000): Promise<void> => {
    const until = Date.now() + deadlineMs;
    while (!check()) {
        if (Date.now() > until) {
            throw new Error("did not happen in time");
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
};

// A service behind a unix door of its own, its door file written where the helper reads it.
const serviceAt = async (doorFile: string, path: string, challenge: Challenge, proven: (proof: Proof) => ProofVerdict, handlerFor?: (link: HelperLink) => KeyringHandler) => {
    const token = randomBytes(32).toString("base64url");
    const link = new HelperLink();
    const { server } = await serveDoor(
        { handler: handlerFor?.(link) ?? keyringHarness([]).keyring, link, token, challenge: () => Promise.resolve(challenge), proven: (_asked, proof) => Promise.resolve(proven(proof)), log: () => undefined },
        { kind: "unix", path },
    );
    const sockets = new Set<Socket>();
    server.on("connection", (socket) => sockets.add(socket));
    await writeFile(doorFile, `${JSON.stringify({ socket: path, token, pid: process.pid })}\n`);
    return {
        link,
        close: () => {
            for (const socket of sockets) {
                socket.destroy();
            }
            if (server.listening) {
                server.close();
            }
        },
    };
};

// A person at the box: answers each recovery-key box from `typing` in turn (cancelling once it runs out), noting each.
const person = (typing: string[]) => {
    const notices: PassphraseNotice[] = [];
    const at: Hands = {
        ...hands,
        passphrase: (notice) => {
            notices.push(notice);
            const typed = typing.shift();
            return Promise.resolve(typed === undefined ? { kind: "cancelled" } : { kind: "answered", passphrase: typed });
        },
    };
    return { notices, hands: at };
};

const opensWith = (proof: Proof): boolean => proof.method === "passphrase" && proof.passphrase === RECOVERY;

const proving = (doorFile: string, at: Hands, lines: string[] = [], desktop?: DesktopWatch) => {
    const stop = new AbortController();
    const gate = new ProofGate();
    const done = keepProving({ doorFile, hands: at, gate, log: (line) => lines.push(line), asked: () => undefined, desktop, retryMs: 20, signal: stop.signal });
    return {
        gate,
        stop: async (): Promise<void> => {
            stop.abort();
            await done;
        },
    };
};

test("a recovery key that did not open the vault is asked for again at once, saying so", async () => {
    const doorFile = join(dir, "door.json");
    const service = await serviceAt(doorFile, join(dir, "a.sock"), { method: "passphrase" }, opensWith);
    const at = person(["my-own-passphrase", RECOVERY]);
    const helper = proving(doorFile, at.hands);
    try {
        await eventually(() => helper.gate.proven);
        expect(service.link.ready).toBe(true);
        expect(at.notices.map((notice) => notice.problem)).toEqual([undefined, WRONG_PROOF]);
    } finally {
        service.close();
        await helper.stop();
    }
});

test("after three keys that did not open it, the box waits for the next need, and then asks afresh", async () => {
    const doorFile = join(dir, "door.json");
    const service = await serviceAt(doorFile, join(dir, "a.sock"), { method: "passphrase" }, opensWith);
    const at = person(["one", "two", "three", RECOVERY]);
    const lines: string[] = [];
    const helper = proving(doorFile, at.hands, lines);
    try {
        await eventually(() => lines.includes("not asking again until something needs a person here"));
        expect(at.notices.map((notice) => notice.problem)).toEqual([undefined, WRONG_PROOF, WRONG_PROOF]);
        helper.gate.want();
        await eventually(() => helper.gate.proven);
        expect(at.notices.at(-1)?.problem).toBeUndefined();
    } finally {
        service.close();
        await helper.stop();
    }
});

test("a helper turned down looks again, asking nobody, when the service restarts with no vault, and is let in", async () => {
    const doorFile = join(dir, "door.json");
    const before = await serviceAt(doorFile, join(dir, "a.sock"), { method: "passphrase" }, opensWith);
    const at = person([]);
    const lines: string[] = [];
    const helper = proving(doorFile, at.hands, lines);
    try {
        await eventually(() => lines.includes("the person did not prove this session"));
        // Started over: the old service gone, a new one with no vault, behind a new door.
        before.close();
        const after = await serviceAt(doorFile, join(dir, "b.sock"), { method: "unset" }, (proof) => proof.method === "unset");
        try {
            await eventually(() => helper.gate.proven);
            expect(after.link.ready).toBe(true);
            expect(at.notices).toHaveLength(1);
        } finally {
            after.close();
        }
    } finally {
        before.close();
        await helper.stop();
    }
});

test("a restarted service that wants a person is passed over without a box, until something needs one", async () => {
    const doorFile = join(dir, "door.json");
    const before = await serviceAt(doorFile, join(dir, "a.sock"), { method: "passphrase" }, opensWith);
    const at = person([]);
    const lines: string[] = [];
    const helper = proving(doorFile, at.hands, lines);
    try {
        await eventually(() => lines.includes("the person did not prove this session"));
        before.close();
        const after = await serviceAt(doorFile, join(dir, "b.sock"), { method: "passphrase" }, opensWith);
        try {
            await eventually(() => lines.includes("the service wants a person: not asking until something needs one"));
            expect(at.notices).toHaveLength(1);
            helper.gate.want();
            await eventually(() => at.notices.length === 2);
        } finally {
            after.close();
        }
    } finally {
        before.close();
        await helper.stop();
    }
});

test("the helper stops if shutdown begins before it waits for another request", async () => {
    const doorFile = join(dir, "door.json");
    const service = await serviceAt(doorFile, join(dir, "a.sock"), { method: "passphrase" }, opensWith);
    const stop = new AbortController();
    const gate = new ProofGate();
    const helper = keepProving({
        doorFile,
        hands: person([]).hands,
        gate,
        log: (line) => {
            if (line === "the person did not prove this session") {
                stop.abort();
            }
        },
        asked: () => undefined,
        signal: stop.signal,
    });
    try {
        await withTimeout(helper, 5000, "the helper stayed waiting after it was stopped");
        expect(stop.signal.aborted).toBe(true);
    } finally {
        stop.abort();
        gate.want();
        service.close();
        await helper;
    }
});

/* NOT ON A TIMER (2026-12-07): a helper with no service behind its door, or whose service went away, finds the next
   door as it is written. The retry here is ten minutes, so only the door being written can have woken it. */

const LONG_RETRY_MS = 600_000;

const provingSlowly = (doorFile: string, at: Hands) => {
    const stop = new AbortController();
    const gate = new ProofGate();
    const done = keepProving({ doorFile, hands: at, gate, log: () => undefined, asked: () => undefined, retryMs: LONG_RETRY_MS, signal: stop.signal });
    return {
        gate,
        stop: async (): Promise<void> => {
            stop.abort();
            await done;
        },
    };
};

test("a helper started before its service proves itself once the door is written", async () => {
    const doorFile = join(dir, "door.json");
    const helper = provingSlowly(doorFile, person([RECOVERY]).hands);
    await new Promise((resolve) => setImmediate(resolve));
    const service = await serviceAt(doorFile, join(dir, "a.sock"), { method: "passphrase" }, opensWith);
    try {
        await eventually(() => helper.gate.proven);
        expect(service.link.ready).toBe(true);
    } finally {
        service.close();
        await helper.stop();
    }
});

test("a helper whose service restarted proves itself to the new one as its door is written", async () => {
    const doorFile = join(dir, "door.json");
    const before = await serviceAt(doorFile, join(dir, "a.sock"), { method: "passphrase" }, opensWith);
    const helper = provingSlowly(doorFile, person([RECOVERY, RECOVERY]).hands);
    try {
        await eventually(() => helper.gate.proven);
        // The old door is left behind, as a stopped service on Windows leaves it, and does not answer.
        before.close();
        await eventually(() => !helper.gate.proven);
        const after = await serviceAt(doorFile, join(dir, "b.sock"), { method: "passphrase" }, opensWith);
        try {
            await eventually(() => after.link.ready);
            expect(helper.gate.proven).toBe(true);
        } finally {
            after.close();
        }
    } finally {
        before.close();
        await helper.stop();
    }
});

/* AFTER A REBOOT (2026-12-04, Ubuntu 24.04): the helper started before anyone signed in, its polkit proof refused for
   want of anyone to ask, waited for a need, and the need then asked twice. */

test("a helper started before the desktop asks nothing until the person's desktop is up, then proves at once", async () => {
    const doorFile = join(dir, "door.json");
    const service = await serviceAt(doorFile, join(dir, "a.sock"), { method: "passphrase" }, opensWith);
    const at = person([RECOVERY]);
    const desktops: Desktop[] = ["away", "away", "starting", "starting"];
    // Each read answers the next of these, and each change is told once the test says so.
    let tell: (() => void) | undefined;
    const told = (): void => {
        const wake = tell;
        tell = undefined;
        wake?.();
    };
    const desktop: DesktopWatch = {
        read: () => Promise.resolve(desktops.shift() ?? "ready"),
        changes: () => ({
            next: (_now, signal) =>
                new Promise<void>((resolve) => {
                    tell = resolve;
                    signal?.addEventListener("abort", () => resolve(), { once: true });
                }),
            close: () => undefined,
        }),
    };
    const lines: string[] = [];
    const helper = proving(doorFile, at.hands, lines, desktop);
    try {
        await eventually(() => lines.includes("nobody is signed in at this computer's screen: not asking until someone is"));
        // Nothing is read again until something changes: the desktop stays as last read, and nobody is asked.
        await new Promise((resolve) => setImmediate(resolve));
        expect(desktops).toHaveLength(3);
        for (let change = 0; change < 3; change++) {
            await eventually(() => tell !== undefined);
            told();
        }
        await eventually(() => lines.includes("the desktop is still starting: asking once it is up"));
        expect(helper.gate.away).toBe(true);
        expect(at.notices).toHaveLength(0);
        await eventually(() => tell !== undefined);
        told();
        await eventually(() => helper.gate.proven);
        expect(helper.gate.away).toBe(false);
        expect(at.notices).toHaveLength(1);
        expect(lines).toContain("nobody is signed in at this computer's screen: not asking until someone is");
    } finally {
        service.close();
        await helper.stop();
    }
});

test("a proof the service could ask nobody about is tried again shortly, not taken as the person's no", async () => {
    const doorFile = join(dir, "door.json");
    let tries = 0;
    const service = await serviceAt(doorFile, join(dir, "a.sock"), { method: "polkit" }, (proof) => {
        tries += 1;
        // polkit's agent registers a moment after the session starts.
        return proof.method === "polkit" && (tries < 3 ? "unasked" : true);
    });
    const lines: string[] = [];
    const helper = proving(doorFile, hands, lines);
    try {
        await eventually(() => helper.gate.proven);
        expect(tries).toBe(3);
        expect(lines).not.toContain("not asking again until something needs a person here");
        expect(lines).toContain("the service could ask nobody for this session's polkit proof yet");
    } finally {
        service.close();
        await helper.stop();
    }
});

test("a desktop with nobody to ask, ever, is tried a few times, then waits for a need like a no", async () => {
    const doorFile = join(dir, "door.json");
    let tries = 0;
    const service = await serviceAt(doorFile, join(dir, "a.sock"), { method: "polkit" }, () => {
        tries += 1;
        return "unasked";
    });
    const lines: string[] = [];
    const helper = proving(doorFile, hands, lines);
    try {
        await eventually(() => lines.includes("not asking again until something needs a person here"));
        expect(tries).toBe(6);
        helper.gate.want();
        await eventually(() => tries === 7);
    } finally {
        service.close();
        await helper.stop();
    }
});

test("the helper's recovery-key box says what went wrong with the last key", async () => {
    const at = person([RECOVERY]);
    await proofFor({ method: "passphrase" }, at.hands, { problem: WRONG_PROOF });
    expect(at.notices[0]).toMatchObject({ problem: WRONG_PROOF });
});

// A service whose requests need a person: answered only once a proven helper is on the link, "nobody is signed in to
// ask" before, as the real service answers while this session has not proved itself. `handled` counts the requests.
const needingPerson = (handled: KeyringRequest[]) => (link: HelperLink): KeyringHandler => ({
    handle: (request) => {
        handled.push(request);
        return Promise.resolve(link.ready ? { ok: true, value: "shown" } : { ok: false, code: "declined", refusal: `Nobody could be asked: ${NO_SESSION}` });
    },
});

test("a session asks nobody at sign-in, and proves itself when a request first needs a person, which then goes again", async () => {
    const doorFile = join(dir, "door.json");
    const handled: KeyringRequest[] = [];
    const service = await serviceAt(doorFile, join(dir, "a.sock"), { method: "passphrase" }, opensWith, needingPerson(handled));
    const at = person([RECOVERY]);
    const lines: string[] = [];
    const stop = new AbortController();
    const gate = new ProofGate();
    const done = keepProving({ doorFile, hands: at.hands, gate, log: (line) => lines.push(line), asked: () => undefined, retryMs: 20, signal: stop.signal, startQuiet: true });
    try {
        await eventually(() => lines.includes("the service wants a person: not asking until something needs one"));
        expect(at.notices).toHaveLength(0);
        const carry = carryRequest({ doorFile, noService: "no service", gate, log: (line) => lines.push(line), method: () => "passphrase" });
        expect(await carry({ op: "reveal", name: "GITHUB" })).toEqual({ ok: true, value: "shown" });
        // One proof, and the request went twice: refused for want of a person, then answered.
        expect(at.notices).toHaveLength(1);
        expect(handled).toHaveLength(2);
        expect(service.link.ready).toBe(true);
    } finally {
        service.close();
        stop.abort();
        await done;
    }
});

test("a sandbox's request is not sent again after the proof (its grant would be spent), and is told where to look", async () => {
    const doorFile = join(dir, "door.json");
    const handled: KeyringRequest[] = [];
    const service = await serviceAt(doorFile, join(dir, "a.sock"), { method: "passphrase" }, opensWith, needingPerson(handled));
    const gate = new ProofGate();
    try {
        const carry = carryRequest({ doorFile, noService: "no service", gate, log: () => undefined, method: () => "passphrase", proofWaitMs: 50 });
        const answer = await carry({ op: "shares", sandbox: "https://a1b2c3d4e5f6.intentic.dev" });
        expect(answer).toMatchObject({ ok: false });
        expect(answer.ok ? "" : answer.refusal).toContain("Passwords is asking for your passphrase");
        expect(handled).toHaveLength(1);
    } finally {
        service.close();
    }
});

test("a request waiting on the proof is told no once the person turns the proof down", async () => {
    const doorFile = join(dir, "door.json");
    const handled: KeyringRequest[] = [];
    const service = await serviceAt(doorFile, join(dir, "a.sock"), { method: "passphrase" }, opensWith, needingPerson(handled));
    const at = person([]);
    const lines: string[] = [];
    const stop = new AbortController();
    const gate = new ProofGate();
    const done = keepProving({ doorFile, hands: at.hands, gate, log: (line) => lines.push(line), asked: () => undefined, retryMs: 20, signal: stop.signal, startQuiet: true });
    try {
        await eventually(() => lines.includes("the service wants a person: not asking until something needs one"));
        // A wait far longer than the test may run: only the no can end it in time.
        const carry = carryRequest({ doorFile, noService: "no service", gate, log: () => undefined, method: () => "passphrase", proofWaitMs: 600_000 });
        const answer = await carry({ op: "reveal", name: "GITHUB" });
        expect(answer).toMatchObject({ ok: false });
        expect(at.notices).toHaveLength(1);
        expect(handled).toHaveLength(1);
    } finally {
        service.close();
        stop.abort();
        await done;
    }
});
