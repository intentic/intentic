import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withTimeout } from "@intentic/base/async";
import { waitFor } from "@intentic/testing/bun";
import { keyringPaths } from "../address.js";
import { type PassphraseNotice, WRONG_PROOF } from "../consent/consent.js";
import type { KeyringRequest } from "../protocol.js";
import type { KeyringHandler } from "../server.js";
import { noTypist, type Typist } from "../typing/typist.js";
import type { ProofVerdict } from "./channel.js";
import type { Challenge, Proof } from "./door.js";
import { testDoor } from "./door.testing.js";
import { carryRequest } from "./carry.js";
import { type Desktop, type DesktopWatch, type Hands, keepProving, proofFor } from "./helper.js";
import { ProofGate } from "./proof-gate.js";
import { HelperLink, NO_SESSION, remoteChoicePrompt, remoteHello, remotePassphrasePrompt, remoteTypist, remoteValuePrompt } from "./remote.js";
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

const eventually = async (check: () => boolean): Promise<void> => {
    await waitFor(() => expect(check()).toBe(true), { timeout: 5000, interval: 10 });
};

let dir: string;
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "door-"));
});
afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

test("before setup a helper is let in unproven, enrols Hello for the service, and answers its boxes and its typing", async () => {
    const seen = { focus: { program: "mstsc.exe", path: "C:\\Windows\\System32\\mstsc.exe", field: "password" as const }, handle: "1/2" };
    const typed: string[] = [];
    const typist: Typist = {
        inspect: () => Promise.resolve({ ok: true, seen }),
        type: (_place, _seen, value) => {
            typed.push(value);
            return Promise.resolve({ ok: true });
        },
    };
    const door = await testDoor({}, join(dir, "door.sock"));
    try {
        await door.letIn({ ...hands, typist });
        const hello = remoteHello(door.link, () => Promise.resolve(undefined));
        expect(await hello.available()).toBe(true);
        const enrolled = await hello.enrol("intentic-keyring", "Y2hhbGxlbmdl", { title: "Set up Passwords", message: "m" });
        expect(enrolled).toEqual({ ok: true, value: { signature: Buffer.from("signed"), publicKey: "AAAA" } });
        expect(await remoteValuePrompt(door.link)({ title: "Save", message: "m", remember: true, username: {} })).toEqual({ kind: "answered", value: "s3cret", remember: true, username: "ada" });
        const choices = [
            { id: "once", label: "Allow once" },
            { id: "deny", label: "Deny" },
        ];
        expect(await remoteChoicePrompt(door.link)({ title: "Let it sign in?", message: "m", choices })).toEqual({ kind: "chosen", id: "deny" });
        // The recovery key comes back as the vault was wrapped with it, however it was typed.
        expect(await remotePassphrasePrompt(door.link)({ title: "Unlock", message: "m" })).toEqual({ kind: "answered", passphrase: RECOVERY });
        const remote = remoteTypist(door.link);
        expect(await remote.inspect({ kind: "window" })).toEqual({ ok: true, seen });
        expect(await remote.type({ kind: "window" }, seen, "value")).toEqual({ ok: true });
        expect(typed).toEqual(["value"]);
    } finally {
        door.close();
    }
});

// A state read asks whether Hello could be added, and a prompt holds the helper's one line until the person answers it:
// waiting its turn there left the desktop app reading Passwords as not answering (2026-11-18).
test("a cached Hello check answers at once while a prompt holds the helper's line", async () => {
    const answer = Promise.withResolvers<{ readonly kind: "cancelled" }>();
    const door = await testDoor({}, join(dir, "door.sock"));
    try {
        const { calls } = await door.letIn({ ...hands, passphrase: () => answer.promise });
        const hello = remoteHello(door.link, () => Promise.resolve(undefined));
        // Nothing known yet: no Hello to add, said at once, and the helper asked behind it.
        expect(await hello.available({ cached: true })).toBe(false);
        await waitFor(async () => expect(await hello.available({ cached: true })).toBe(true));
        const prompt = remotePassphrasePrompt(door.link)({ title: "Unlock", message: "m" });
        await eventually(() => calls.length === 2);
        // The person has not answered, so an answer here did not wait for them.
        expect(await hello.available({ cached: true })).toBe(true);
        answer.resolve({ kind: "cancelled" });
        expect(await prompt).toEqual({ kind: "cancelled" });
    } finally {
        door.close();
    }
});

// Copy under the service (2026-12-04): the service's typist had no clipboard, so Copy always said it could not reach one.
test("Copy goes through the door to the helper, which clears its session's clipboard itself", async () => {
    const copied: unknown[] = [];
    const clipboard: Typist["clipboard"] = {
        copy: (value, clearAfterSeconds) => {
            copied.push([value, clearAfterSeconds]);
            return Promise.resolve({ ok: true });
        },
    };
    const door = await testDoor({}, join(dir, "door.sock"));
    try {
        // The service's typist (service-run.ts) is the one that copies. Nobody signed in: said at once.
        const remote = remoteTypist(door.link).clipboard;
        expect(await remote?.copy("hunter2", 30)).toMatchObject({ ok: false });
        const { calls } = await door.letIn({ ...hands, typist: { ...hands.typist, clipboard } });
        expect(await remote?.copy("hunter2", 30)).toEqual({ ok: true });
        expect(copied).toEqual([["hunter2", 30]]);
        expect(calls).toHaveLength(1);
    } finally {
        door.close();
    }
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

// A service behind a unix door of its own, its door file written where the helper reads it.
const serviceAt = async (doorFile: string, path: string, asks: Challenge, proven: (proof: Proof) => ProofVerdict, handlerFor?: (link: HelperLink) => KeyringHandler) => {
    const link = new HelperLink();
    const door = await testDoor({ link, asks, proven: (_asked, proof) => Promise.resolve(proven(proof)), ...(handlerFor === undefined ? {} : { handler: handlerFor(link) }) }, path);
    await writeFile(doorFile, `${JSON.stringify({ socket: path, token: door.token, pid: process.pid })}\n`);
    return door;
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

const proving = (doorFile: string, at: Hands, options: Partial<Pick<Parameters<typeof keepProving>[0], "desktop" | "retryMs" | "startQuiet">> = {}) => {
    const stop = new AbortController();
    const gate = new ProofGate();
    const lines: string[] = [];
    const done = keepProving({ doorFile, hands: at, gate, log: (line) => lines.push(line), asked: () => undefined, retryMs: 20, signal: stop.signal, ...options });
    return {
        gate,
        lines,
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
    const helper = proving(doorFile, at.hands);
    const { lines } = helper;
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
    const helper = proving(doorFile, at.hands);
    const { lines } = helper;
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
    const helper = proving(doorFile, at.hands);
    const { lines } = helper;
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

const LONG = { retryMs: 600_000 };

test("a helper started before its service proves itself once the door is written", async () => {
    const doorFile = join(dir, "door.json");
    const helper = proving(doorFile, person([RECOVERY]).hands, LONG);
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
    const helper = proving(doorFile, person([RECOVERY, RECOVERY]).hands, LONG);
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
    const helper = proving(doorFile, at.hands, { desktop });
    const { lines } = helper;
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
    const helper = proving(doorFile, hands);
    const { lines } = helper;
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
    const helper = proving(doorFile, hands);
    const { lines } = helper;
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
    const helper = proving(doorFile, at.hands, { startQuiet: true });
    const { gate, lines } = helper;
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
        await helper.stop();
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
    const helper = proving(doorFile, at.hands, { startQuiet: true });
    const { gate, lines } = helper;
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
        await helper.stop();
    }
});
