import { readFile, stat } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { type Backoff, createBackoff, sleep, whenAborted } from "@intentic/base/async";
import { claimPidFile } from "@intentic/local-agent";
import { keyringPaths } from "../address.js";
import { type ChoicePrompt, type HelloDriver, type PassphrasePrompt, type ValuePrompt, WRONG_PROOF } from "../consent/consent.js";
import { KEYRING_RESPONSES, type KeyringOp, type KeyringRequest, type KeyringResponse } from "../protocol.js";
import { realRunner, type Runner } from "../run.js";
import { serveKeyring } from "../server.js";
import type { Typist } from "../typing/typist.js";
import { KEYRING_VERSION } from "../version.js";
import { type AppsWatch, appsWatchFor } from "../watch/apps.js";
import { type Challenge, ChallengeSchema, type DoorFile, DoorFileSchema, type HelperCall, HelperCallSchema, type HelperReply, type Proof, VerdictSchema } from "./door.js";
import { LineSocket } from "./lines.js";
import { asRecoveryKey } from "./recovery.js";
import { neededPerson, ProofGate, proofAsked } from "./proof-gate.js";
import { watchPath } from "./path-watch.js";
import { passphraseNoticeOf } from "./remote.js";

// `intentic-keyring session`: the protected keyring's hands in this user's session, started at sign-in. It does two
// things. It keeps the user's own pipe answering (intentic-machine, intentic-askpass and the CLI keep asking there) by
// carrying each request through the door to the service. And it is the service's way to a person and a keyboard: it
// proves a person is at this session once (Windows Hello, a polkit yes, or the recovery key, asked again at once with
// what went wrong when the key did not open the vault; after a no, asked again only when something needs a person or
// the service restarted, proof-gate.ts), then shows the service's prompts and type-once box and does its
// typing. Started before the desktop (Linux, at boot), it waits for the person's desktop before it asks anything
// (desktop-linux.ts). It holds no vault and no key; what it carries is one prompt's answer or one value being typed at a time.
// While the person lets Passwords remember what they type in programs, it also runs the focus watcher that offers the "Fill with Intentic" chip (watch/).

const RETRY_MS = 5_000;
// The longest a door that is there but does not answer waits before it is tried again: a new door is tried as soon as
// it is written, so this is for a service that hangs, or a stale door on Windows of a service that stopped.
const RETRY_CAP_MS = 5 * 60_000;
// How many times in a row a proof the service could ask nobody about is tried again before waiting for a need: a polkit
// agent that registers late is there within seconds; a desktop without one never gets one.
const UNASKED_TRIES = 6;
// How many recovery keys the sign-in proof takes in a row before it waits for the next need, as the service's own
// prompt does (consent.ts PASSPHRASE_TRIES).
const PROOF_TRIES = 3;
const REQUEST_DEADLINE_MS = 135_000;

// What differs between Windows and Linux (session-windows.ts, session-linux.ts).
export interface SessionPlatform {
    // The door file the service writes.
    readonly doorFile: string;
    readonly hands: Hands;
    // Why nothing answers when there is no door yet.
    readonly noService: string;
    // Whether the person's desktop is there to ask in yet, where the helper may start before it (desktop-linux.ts).
    readonly desktop?: DesktopWatch;
}

/**
 * The person's desktop, as the helper asks it before a proof that may ask them: `ready`; `starting` (signed in, the
 * desktop and its polkit agent still coming up); `away` (nobody signed in at this computer's screen, or their session
 * in the background).
 */
export type Desktop = "ready" | "starting" | "away";

/** The person's desktop as the helper follows it: read afresh, and told when it may have changed. */
export interface DesktopWatch {
    readonly read: () => Promise<Desktop>;
    // Watches until closed: `next` resolves once something happened since the last `next` that may change what `read`
    // says, at once if something did, given what it said last (`now`), or when `signal` aborts.
    readonly changes: () => { readonly next: (now: Desktop, signal?: AbortSignal) => Promise<void>; readonly close: () => void };
}

export interface Hands {
    // Windows Hello, where this session has it.
    readonly hello: HelloDriver | undefined;
    readonly passphrase: PassphrasePrompt;
    // The type-once box, where this session can show one.
    readonly value: ValuePrompt | undefined;
    // The choice dialog (an agent's need), where this session can show one.
    readonly choose: ChoicePrompt | undefined;
    readonly typist: Typist;
}

const readDoor = async (path: string): Promise<DoorFile | undefined> => {
    try {
        const parsed = DoorFileSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
        return parsed.success ? parsed.data : undefined;
    } catch {
        // allow(silent-catch): no door yet is the service not having started, which the caller waits out
        return undefined;
    }
};

const dial = (door: DoorFile): Socket => ("port" in door ? connect({ host: "127.0.0.1", port: door.port }) : connect(door.socket));

// One request carried to the service and its answer back, parsed as the op's own (protocol.ts).
const throughDoor = async (door: DoorFile, request: KeyringRequest): Promise<KeyringResponse<KeyringOp>> => {
    const socket = dial(door);
    const lines = new LineSocket(socket);
    await new Promise<void>((resolve, reject) => {
        socket.once("connect", resolve);
        socket.once("error", reject);
    });
    lines.send({ door: door.token, as: "request" });
    lines.send(request);
    const answer = await lines.nextOf(KEYRING_RESPONSES[request.op], REQUEST_DEADLINE_MS);
    lines.end();
    return answer ?? { ok: false, code: "unavailable", refusal: "Passwords' service did not answer: is it running?" };
};

const UNAVAILABLE_HELLO = { ok: false, cancelled: false, reason: "Windows Hello is not on this computer" } as const;

// The typist's calls: where the focus is, typing there, and Copy.
const answerTyping = async (typist: Typist, call: Extract<HelperCall, { call: "inspect" | "type" | "clipboard" }>): Promise<HelperReply> => {
    switch (call.call) {
        case "inspect":
            return await typist.inspect(call.place);
        case "type":
            return await typist.type(call.place, call.seen, call.value);
        case "clipboard":
            return (await typist.clipboard?.copy(call.value, call.clearAfterSeconds)) ?? { ok: false, reason: "This session has no clipboard Passwords can reach." };
    }
};

export const answerCall = async (hands: Hands, call: HelperCall): Promise<HelperReply> => {
    switch (call.call) {
        case "sign": {
            const signed = (await hands.hello?.sign(call.credential, call.challenge, { title: call.title, message: call.message })) ?? UNAVAILABLE_HELLO;
            return signed.ok ? { ok: true, signature: signed.value.toString("base64") } : { ok: false, cancelled: signed.cancelled, reason: signed.reason };
        }
        case "hello-available":
            return { available: (await hands.hello?.available()) === true };
        case "enrol": {
            const made = (await hands.hello?.enrol(call.credential, call.challenge, { title: call.title, message: call.message })) ?? UNAVAILABLE_HELLO;
            return made.ok ? { ok: true, signature: made.value.signature.toString("base64"), publicKey: made.value.publicKey } : { ok: false, cancelled: made.cancelled, reason: made.reason };
        }
        case "passphrase":
            return await hands.passphrase(passphraseNoticeOf(call.title, call.message));
        case "value":
            return hands.value === undefined
                ? { kind: "unavailable", reason: "this session cannot show Passwords' own box" }
                : await hands.value({ title: call.title, message: call.message, remember: call.remember, username: call.username });
        case "choice":
            return hands.choose === undefined ? { kind: "unavailable", reason: "this session cannot show Passwords' choice" } : await hands.choose({ title: call.title, message: call.message, choices: call.choices });
        default:
            return await answerTyping(hands.typist, call);
    }
};

const PROOF_NOTICE = {
    title: "Confirm it's you",
    message: "Once per sign-in, so Passwords can ask you things and type for you.",
};

/** What the helper answers a challenge with: `problem` says what went wrong with the last recovery key. Exported for its test. */
export const proofFor = async (challenge: Challenge, hands: Hands, { pid = process.pid, problem }: { readonly pid?: number; readonly problem?: string | undefined } = {}): Promise<Proof> => {
    switch (challenge.method) {
        case "hello": {
            const signed = await hands.hello?.sign(challenge.credential, challenge.challenge, PROOF_NOTICE);
            return signed?.ok === true ? { method: "hello", signature: signed.value.toString("base64") } : { method: "declined" };
        }
        case "polkit":
            // The service asks polkit about this process, which shows its own dialog in this session: nothing to type here.
            return { method: "polkit", pid };
        case "passphrase": {
            // The challenge does not say whether this vault has a master password (a field there would turn away a helper
            // a release behind), so the box asks for either, and says so beside its field.
            const typed = await hands.passphrase({ title: PROOF_NOTICE.title, message: PROOF_NOTICE.message, problem, asks: "either" });
            return typed.kind === "answered" ? { method: "passphrase", passphrase: asRecoveryKey(typed.passphrase) } : { method: "declined" };
        }
        case "unset":
            return { method: "unset" };
    }
};

// A polkit proof waits on the person at polkit's dialog, up to 125 s (polkit-linux.ts). A helper that gave up at 30 s
// dialled again while the first dialog was still up, and the person, having answered it, got a second one.
const VERDICT_DEADLINE_MS = 150_000;

// How one connection to the service ended: lost (`gone`, tried again shortly), nobody there to ask (`unasked`, tried
// again shortly a few times), turned down by the person or refused (`declined`), a recovery key that did not open the
// vault (`wrong-key`, asked again at once), or a quiet look that found the service wants a person (`passed-over`). The
// last three wait for a need before asking again (proof-gate.ts).
type LineOutcome = "gone" | "unasked" | "declined" | "wrong-key" | "passed-over";

// How the helper answers this connection's challenge: `quiet` (after a restart, nobody asked for it) proves only where
// nothing needs a person, and `problem` is what went wrong with the last recovery key.
interface Look {
    readonly quiet: boolean;
    readonly problem?: string | undefined;
}

// The helper's own connection: proven once, then answering the service's calls until it closes.
const holdTheLine = async (door: DoorFile, hands: Hands, gate: ProofGate, log: (message: string) => void, asked: (method: Challenge["method"]) => void, look: Look): Promise<LineOutcome> => {
    const lines = new LineSocket(dial(door));
    lines.send({ door: door.token, as: "helper" });
    const challenge = await lines.nextOf(ChallengeSchema, 30_000);
    if (challenge === undefined) {
        lines.end();
        return "gone";
    }
    asked(challenge.method);
    if (look.quiet && challenge.method !== "unset") {
        // Only a service with no vault yet asks nothing of the person; anything else waits for a need, as before.
        lines.send({ method: "declined" });
        lines.end();
        return "passed-over";
    }
    const proof = await proofFor(challenge, hands, { problem: look.problem });
    lines.send(proof);
    const verdict = await lines.nextOf(VerdictSchema, VERDICT_DEADLINE_MS);
    if (verdict === undefined) {
        lines.end();
        log("the service did not answer this session's proof");
        return "gone";
    }
    if (!verdict.ok) {
        lines.end();
        if (proof.method === "declined") {
            log("the person did not prove this session");
            return "declined";
        }
        if (verdict.unasked === true) {
            log(`the service could ask nobody for this session's ${proof.method} proof yet`);
            return "unasked";
        }
        log(`the service refused this session's ${proof.method} proof`);
        return proof.method === "passphrase" ? "wrong-key" : "declined";
    }
    gate.settle(true);
    log(`proved this session with ${proof.method}`);
    try {
        for (;;) {
            // No deadline: the line waits for the service's next call however long that is, and ends when it closes. A
            // call this helper cannot read (a newer service's) is skipped.
            const call = await lines.nextOf(HelperCallSchema);
            if (call === undefined) {
                if (lines.closed) {
                    return "gone";
                }
                continue;
            }
            lines.send({ id: call.id, reply: await answerCall(hands, call) });
        }
    } finally {
        gate.settle(false);
    }
};

// Whether nothing is at `path` at all (a service not started, or stopped, on Linux taking its door's folder with it),
// as against a door that is there but could not be read or did not answer.
const doorMissing = async (path: string): Promise<boolean> => {
    try {
        await stat(path);
        return false;
    } catch (error) {
        // SAFETY: fs/promises rejects with an errno error, whose `code` is read and nothing else.
        return (error as NodeJS.ErrnoException).code === "ENOENT";
    }
};

// Until the door file changes (a service started, or restarted behind a new door), `signal` aborts, or `retryMs` passes
// where it is given. Watched, not read again on a timer (path-watch.ts); where nothing on the way to it can be watched,
// `fallbackMs` stands in for the change.
const untilDoorChanges = async (doorFile: string, { retryMs, fallbackMs, signal }: { readonly retryMs: number | undefined; readonly fallbackMs: number; readonly signal: AbortSignal | undefined }): Promise<void> => {
    const changed = new AbortController();
    const unhook = whenAborted(signal, () => changed.abort());
    const watch = watchPath(doorFile, () => changed.abort());
    try {
        // A door written between the look that found none and the watch starting is not waited past.
        if (retryMs === undefined && watch.watching && (await readDoor(doorFile)) !== undefined) {
            return;
        }
        const ms = retryMs ?? (watch.watching ? undefined : fallbackMs);
        await (ms === undefined ? new Promise<void>((resolve) => whenAborted(changed.signal, resolve)) : sleep(ms, { signal: changed.signal }));
    } finally {
        watch.close();
        unhook();
    }
};

// While the helper waits for a need: says `changed` once the door file names a different service than `token`'s (a
// reset or an update restarted it), whose first question may need nobody. The file is read when it changes; where
// nothing on the way to it can be watched, every `everyMs` as before.
const watchDoor = (path: string, token: string | undefined, changed: () => void, everyMs: number) => {
    const watching = new AbortController();
    const look = async (): Promise<void> => {
        const now = watching.signal.aborted ? undefined : await readDoor(path);
        if (!watching.signal.aborted && now !== undefined && now.token !== token) {
            watching.abort();
            changed();
        }
    };
    const watch = watchPath(path, () => void look());
    whenAborted(watching.signal, () => watch.close());
    if (!watch.watching) {
        void (async () => {
            // allow(product-polling): nothing on the way to the door file could be watched, so it is read again on a timer
            while (!watching.signal.aborted) {
                await sleep(everyMs, { signal: watching.signal });
                await look();
            }
        })();
    }
    // A door replaced between the look that gave `token` and the watch starting.
    void look();
    return watching;
};

type AskService = (request: KeyringRequest) => Promise<KeyringResponse<KeyringOp> | undefined>;

// Ops whose answer does not carry the switch but which may change it: a vault set up starts from the defaults.
const MAY_SWITCH_REMEMBER: ReadonlySet<KeyringOp> = new Set(["setup"]);

/**
 * The chip's watcher, on while the vault says the person lets Passwords remember what they type in programs. Nothing
 * reads that on a timer: it is asked when the helper starts and whenever a service is behind the door again (started,
 * restarted, reset), and taken from what passes through the helper's pipe, where every request of the user's programs
 * comes: a state read or a settings change answers with the switch, and a setup is followed by asking. A read that gets
 * no answer leaves the watcher as it is. Exported for its test.
 */
export const followRememberApps = (ask: AskService, watch: AppsWatch | undefined) => {
    const apply = (on: boolean): void => {
        if (on) {
            watch?.start();
        } else {
            watch?.stop();
        }
    };
    const fromAnswer = (op: KeyringOp, answer: KeyringResponse<KeyringOp>): boolean | undefined => {
        if (!answer.ok) {
            return undefined;
        }
        if (op === "state" && "state" in answer) {
            return answer.state.remember?.apps === true;
        }
        if (op === "set-settings" && "settings" in answer) {
            return answer.settings.remember.apps;
        }
        return undefined;
    };
    // One read at a time; a reason to read again that comes during one asks for one more.
    let asking: Promise<void> | undefined;
    let again = false;
    const recheck = (): Promise<void> => {
        if (asking !== undefined) {
            again = true;
            return asking;
        }
        asking = (async () => {
            do {
                again = false;
                const answer = await ask({ op: "state" });
                const on = answer === undefined ? undefined : fromAnswer("state", answer);
                if (on !== undefined) {
                    apply(on);
                }
            } while (again);
        })().finally(() => {
            asking = undefined;
        });
        return asking;
    };
    return {
        recheck,
        // A request this helper carried and the service's answer to it.
        seen: (request: KeyringRequest, answer: KeyringResponse<KeyringOp>): void => {
            const on = fromAnswer(request.op, answer);
            if (on !== undefined) {
                apply(on);
            } else if (answer.ok && MAY_SWITCH_REMEMBER.has(request.op)) {
                void recheck();
            }
        },
    };
};

export interface Proving {
    readonly doorFile: string;
    readonly hands: Hands;
    readonly gate: ProofGate;
    readonly log: (message: string) => void;
    // What the service asked this session for, so a refusal can tell the person where to look (proofAsked).
    readonly asked: (method: Challenge["method"]) => void;
    // Whether the person's desktop is there to ask in (SessionPlatform.desktop); absent, it always is.
    readonly desktop?: DesktopWatch | undefined;
    // A door found, by its token, as each connection to the service starts.
    readonly onDoor?: (token: string) => void;
    // The first wait before a door that did not answer is tried again, doubling up to RETRY_CAP_MS; and how long a
    // proof nobody could be asked about waits before it is tried again.
    readonly retryMs?: number;
    // Stops it, for a test; a session's runs until the process ends.
    readonly signal?: AbortSignal;
}

// One connection to the service behind the door file, its challenge answered as `look` says.
const tryDoor = async ({ doorFile, hands, gate, log, asked, onDoor }: Proving, look: Look): Promise<{ readonly outcome: LineOutcome; readonly token: string | undefined }> => {
    const door = await readDoor(doorFile);
    if (door === undefined) {
        return { outcome: "gone", token: undefined };
    }
    onDoor?.(door.token);
    try {
        return { outcome: await holdTheLine(door, hands, gate, log, asked, look), token: door.token };
    } catch (error) {
        log(`lost the service: ${error instanceof Error ? error.message : "unknown error"}`);
        return { outcome: "gone", token: door.token };
    }
};

// After a no: waits for a need, or for the door to name a new service (`token` is the one it named), and says how to
// answer next. Undefined once `signal` stopped it.
const waitForNeed = async ({ doorFile, gate, log, retryMs = RETRY_MS, signal }: Proving, token: string | undefined): Promise<Look | undefined> => {
    const watching = watchDoor(doorFile, token, () => gate.restarted(), retryMs);
    const stop = (): void => gate.restarted();
    signal?.addEventListener("abort", stop, { once: true });
    const why = await gate.whenWanted();
    signal?.removeEventListener("abort", stop);
    watching.abort();
    if (signal?.aborted === true) {
        return undefined;
    }
    if (why === "restarted") {
        log("the service restarted: looking at what it asks, asking nobody");
    }
    return { quiet: why === "restarted" };
};

// Before a proof that may ask the person: until their desktop is there to ask in (the gate says the person is away
// meanwhile, so a need is not told a box is up). Looked at again when something that decides it changes (desktop-linux.ts),
// never on a timer of its own. False once `signal` stopped it.
const untilDesktop = async ({ desktop, gate, log, signal }: Proving): Promise<boolean> => {
    if (desktop === undefined) {
        return true;
    }
    // Watching before the first look, so a change between that look and the wait is not missed.
    const changes = desktop.changes();
    try {
        let said: Desktop | undefined;
        for (;;) {
            const now = await desktop.read();
            gate.markAway(now !== "ready");
            if (now === "ready") {
                if (said !== undefined) {
                    log("the desktop is up: proving this session");
                }
                return true;
            }
            if (now !== said) {
                log(now === "away" ? "nobody is signed in at this computer's screen: not asking until someone is" : "the desktop is still starting: asking once it is up");
                said = now;
            }
            await changes.next(now, signal);
            if (signal?.aborted === true) {
                return false;
            }
        }
    } finally {
        changes.close();
    }
};

// How the connections so far went, for what the next one does: keys in a row that did not open the vault, proofs in a
// row nobody could be asked about, and the ladder a door that does not answer is tried again on.
interface Tally {
    wrongKeys: number;
    unasked: number;
    readonly lost: Backoff;
    readonly retryMs: number;
}

// After one connection ended as `outcome`: waits as that calls for, and says how to answer the next one. Undefined once
// `signal` stopped it.
const nextLook = async (proving: Proving, tally: Tally, outcome: LineOutcome, token: string | undefined): Promise<Look | undefined> => {
    tally.wrongKeys = outcome === "wrong-key" ? tally.wrongKeys + 1 : 0;
    tally.unasked = outcome === "unasked" ? tally.unasked + 1 : 0;
    if (outcome === "gone") {
        // No door: tried again once one is written. A door there that did not answer: also on the ladder, since its
        // service may yet, behind the same door.
        const missing = await doorMissing(proving.doorFile);
        await untilDoorChanges(proving.doorFile, { retryMs: missing ? undefined : tally.lost.next(), fallbackMs: tally.retryMs, signal: proving.signal });
        return { quiet: false };
    }
    tally.lost.reset();
    if (outcome === "wrong-key" && tally.wrongKeys < PROOF_TRIES) {
        // A key that did not open the vault is asked for again at once, saying so, rather than the box just closing.
        return { quiet: false, problem: WRONG_PROOF };
    }
    if (outcome === "unasked" && tally.unasked < UNASKED_TRIES) {
        await sleep(tally.retryMs, { signal: proving.signal });
        return { quiet: false };
    }
    tally.wrongKeys = 0;
    tally.unasked = 0;
    proving.log(outcome === "passed-over" ? "the service wants a person: not asking until something needs one" : "not asking again until something needs a person here");
    return await waitForNeed(proving, token);
};

/** The helper's side of the door for as long as the session lasts: proven, serving, and proven again. Exported for its test. */
export const keepProving = async (proving: Proving): Promise<void> => {
    const retryMs = proving.retryMs ?? RETRY_MS;
    const tally: Tally = { wrongKeys: 0, unasked: 0, lost: createBackoff({ floorMs: retryMs, capMs: Math.max(retryMs, RETRY_CAP_MS) }), retryMs };
    let look: Look | undefined = { quiet: false };
    // allow(product-polling): what waits in here (nextLook) is a retry after a failure, a service that did not answer
    // or a proof nobody could be asked about yet, never a timer while all is well
    while (look !== undefined && proving.signal?.aborted !== true) {
        // A quiet look asks nobody; anything else waits for someone to ask.
        if (!look.quiet && !(await untilDesktop(proving))) {
            return;
        }
        const { outcome, token } = await tryDoor(proving, look);
        look = await nextLook(proving, tally, outcome, token);
    }
};

export const runSession = async (platformOf: (runner: Runner) => Promise<SessionPlatform>, runner: Runner = realRunner): Promise<void> => {
    const own = keyringPaths();
    const claim = await claimPidFile(own.pid, own.dir, { pid: process.pid, build: KEYRING_VERSION, supervisor: "session" });
    if (!claim.claimed) {
        throw new Error(`A keyring is running already (pid ${String(claim.holder.pid)}).`);
    }
    const platform = await platformOf(runner);
    const log = (message: string): void => {
        process.stderr.write(`${new Date().toISOString()} session: ${message}\n`);
    };
    const ask = async (request: KeyringRequest): Promise<KeyringResponse<KeyringOp> | undefined> => {
        const door = await readDoor(platform.doorFile);
        // allow(silent-catch): a service that does not answer is no answer, which the watcher reads as off until next time
        return door === undefined ? undefined : await throughDoor(door, request).catch(() => undefined);
    };
    const gate = new ProofGate();
    const remember = followRememberApps(ask, appsWatchFor(runner, ask, log));
    let method: Challenge["method"] | undefined;
    await serveKeyring(
        {
            handle: async (request) => {
                const door = await readDoor(platform.doorFile);
                if (door === undefined) {
                    return { ok: false, code: "no-keyring", refusal: platform.noService };
                }
                const answer = await throughDoor(door, request);
                remember.seen(request, answer);
                // Nobody at the screen yet: the service's own "nobody is signed in to ask" is the truth, and the helper
                // proves itself once someone is.
                if (gate.proven || gate.away || !neededPerson(answer)) {
                    return answer;
                }
                // Nobody here to ask, because the person turned the sign-in proof down: ask for it again now, and say where.
                log(`${request.op} needed a person: asking this session to prove itself again`);
                gate.want();
                return { ...answer, refusal: proofAsked(method) };
            },
        },
        own.address,
        log,
    );
    void remember.recheck();
    let lastDoor: string | undefined;
    await keepProving({
        doorFile: platform.doorFile,
        hands: platform.hands,
        gate,
        log,
        desktop: platform.desktop,
        asked: (asked) => {
            method = asked;
        },
        // A service new behind the door may hold another vault (set up afresh, reset): what it says of the switch is read.
        onDoor: (token) => {
            if (token !== lastDoor) {
                lastDoor = token;
                void remember.recheck();
            }
        },
    });
};
