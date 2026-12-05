import { randomBytes } from "node:crypto";
import { serialLock } from "@intentic/base/async";
import { z } from "zod";
import {
    type ChoiceAnswer,
    type ChoicePrompt,
    type HelloDriver,
    type HelloResult,
    type PassphraseAsks,
    type PassphraseNotice,
    type PassphrasePrompt,
    PROBLEM_LEAD,
    type PromptAnswer,
    RECOVERY_FILE,
    type ValueAnswer,
    type ValuePrompt,
} from "../consent/consent.js";
import type { Clipboard, ClipboardWrite } from "../typing/clipboard.js";
import type { Inspected, Typed, Typist } from "../typing/typist.js";
import type { HelperCall } from "./door.js";
import { helloSigned } from "./hello-verify.js";
import type { LineSocket } from "./lines.js";
import { asRecoveryKey } from "./recovery.js";
import { AvailableSchema, ChosenSchema, CopiedSchema, EnrolledSchema, InspectedSchema, SignedSchema, TypedPassphraseSchema, TypedSchema, TypedValueSchema } from "./wire.js";

// The protected service's way to a person and a keyboard: the session helper, connected through the door and proven by
// a Hello signature, a polkit yes or the recovery key (door.ts). Every prompt and every typing goes to it, one call at a
// time; with no helper connected, a prompt is answered "nobody is signed in to ask" and a typing "no session to type in".

// A person may take two minutes at Windows Hello; typing a long value takes a while too.
const PROMPT_DEADLINE_MS = 130_000;
// "Can Hello sign here?" is one quick PowerShell call on the helper's side, which keeps its answer a while.
const AVAILABLE_DEADLINE_MS = 20_000;
// How long the service takes the helper's last answer as it stands, as the helper keeps its own (consent-windows.ts).
const AVAILABLE_FRESH_MS = 5 * 60_000;
const TYPING_DEADLINE_MS = 70_000;
// wl-copy, xclip or PowerShell's Set-Clipboard, each given 10 s on the helper's side (clipboard.ts). A helper a release
// behind skips a call it does not know, so this is also how long Copy waits on one before saying it did not answer.
const CLIPBOARD_DEADLINE_MS = 20_000;

type CallBody<C extends HelperCall> = C extends unknown ? Omit<C, "id"> : never;

export class HelperLink {
    #helper: LineSocket | undefined;
    #next = 1;
    readonly #one = serialLock();

    readonly #waiting = new Set<() => void>();

    // The proven helper, replacing any before it.
    attach(helper: LineSocket): void {
        this.#helper?.end();
        this.#helper = helper;
        for (const wake of this.#waiting) {
            wake();
        }
        this.#waiting.clear();
    }

    // The helper let go: its line ends, and it dials again and proves itself to whatever the service asks by then.
    drop(): void {
        this.#helper?.end();
        this.#helper = undefined;
    }

    get ready(): boolean {
        return this.#helper !== undefined && !this.#helper.closed;
    }

    /** Resolves true once a proven helper is connected, at once if one is, or false after `deadlineMs` without one. */
    async whenReady(deadlineMs: number): Promise<boolean> {
        if (this.ready) {
            return true;
        }
        let wake: (() => void) | undefined;
        const attached = new Promise<true>((resolve) => {
            wake = () => resolve(true);
            this.#waiting.add(wake);
        });
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<false>((resolve) => {
            timer = setTimeout(() => resolve(false), deadlineMs);
        });
        try {
            return await Promise.race([attached, late]);
        } finally {
            clearTimeout(timer);
            if (wake !== undefined) {
                this.#waiting.delete(wake);
            }
        }
    }

    // One call answered by the helper as `schema` says, or undefined when there is none or it did not answer in time.
    async call<T>(body: CallBody<HelperCall>, schema: z.ZodType<T>, deadlineMs: number): Promise<T | undefined> {
        return await this.#one(async () => {
            const helper = this.#helper;
            if (helper === undefined || helper.closed) {
                return undefined;
            }
            const id = this.#next++;
            const envelope = z.object({ id: z.number(), reply: schema });
            helper.send({ id, ...body });
            for (;;) {
                const reply = await helper.nextOf(envelope, deadlineMs);
                if (reply === undefined) {
                    return undefined;
                }
                // An answer to an earlier call that timed out is dropped: only this id's answers this call.
                if (reply.id === id) {
                    return reply.reply;
                }
            }
        });
    }
}

export const NO_SESSION = "nobody is signed in to ask: Passwords' session helper starts at sign-in";

export interface HelloPin {
    readonly credential: string;
    readonly publicKey: string;
}

// Windows Hello, through the helper: a signature the helper returns counts only as the TPM key's (helloSigned). Before
// setup nothing is pinned, and the helper both says whether Hello can sign and makes the credential setup pins; once a
// key is pinned the service keeps it, and a helper cannot enrol another.
export const remoteHello = (link: HelperLink, pin: () => Promise<HelloPin | undefined>, now: () => number = Date.now): HelloDriver => {
    // What the helper last said of Hello, and when: every state read asks (whether Hello could be added), and it must not
    // wait behind a prompt holding the helper's one line, which left the desktop app reading Passwords as not answering.
    let known: { readonly available: boolean; readonly at: number } | undefined;
    let asking: Promise<boolean> | undefined;
    const ask = async (): Promise<boolean> => {
        asking ??= (async () => {
            try {
                const reply = await link.call({ call: "hello-available" }, AvailableSchema, AVAILABLE_DEADLINE_MS);
                if (reply !== undefined) {
                    known = { available: reply.available, at: now() };
                }
                return reply?.available === true;
            } finally {
                asking = undefined;
            }
        })();
        return await asking;
    };
    const sign = async (credential: string, challenge: string, title: string, message: string): Promise<HelloResult<Buffer>> => {
        const reply = await link.call({ call: "sign", credential, challenge, title, message }, SignedSchema, PROMPT_DEADLINE_MS);
        if (reply === undefined) {
            return { ok: false, cancelled: false, reason: link.ready ? "the session helper did not answer" : NO_SESSION };
        }
        return reply.ok ? { ok: true, value: Buffer.from(reply.signature, "base64") } : { ok: false, cancelled: reply.cancelled, reason: reply.reason };
    };
    return {
        available: async ({ cached = false } = {}) => {
            if (!link.ready) {
                return false;
            }
            if ((await pin()) !== undefined) {
                return true;
            }
            if (cached) {
                // The last answer now, and a fresh one asked for behind whatever holds the line: none yet reads as no
                // Hello to add, which the next read corrects.
                if (known === undefined || now() - known.at >= AVAILABLE_FRESH_MS) {
                    // allow(silent-catch): the next read asks again; this one already answered from what was known
                    ask().catch(() => undefined);
                }
                return known?.available === true;
            }
            return await ask();
        },
        enrol: async (credential, challenge, notice) => {
            if ((await pin()) !== undefined) {
                return { ok: false, cancelled: false, reason: "Passwords keeps the Windows Hello key it was set up with" };
            }
            const reply = await link.call({ call: "enrol", credential, challenge, title: notice.title, message: notice.message }, EnrolledSchema, PROMPT_DEADLINE_MS);
            if (reply === undefined) {
                return { ok: false, cancelled: false, reason: link.ready ? "the session helper did not answer" : NO_SESSION };
            }
            return reply.ok ? { ok: true, value: { signature: Buffer.from(reply.signature, "base64"), publicKey: reply.publicKey } } : reply;
        },
        sign: async (credential, challenge, notice) => await sign(credential, challenge, notice.title, notice.message),
        // A yes while unlocked: a signature over a challenge made just now, checked against the pinned key.
        verify: async (notice) => {
            const pinned = await pin();
            if (pinned === undefined) {
                return { ok: false, cancelled: false, reason: "this keyring has no Windows Hello key" };
            }
            const challenge = randomBytes(32).toString("base64url");
            const signed = await sign(pinned.credential, challenge, notice.title, notice.message);
            if (!signed.ok) {
                return signed;
            }
            return helloSigned(pinned.publicKey, challenge, signed.value.toString("base64"))
                ? { ok: true, value: true }
                : { ok: false, cancelled: false, reason: "the signature was not this keyring's Windows Hello key" };
        },
    };
};

// What the recovery prompt adds to the request it is shown for: the passphrase box is where the recovery key goes.
const RECOVERY_HINT = `Your recovery key is the one Passwords showed once, when it was set up. If you saved it, it is in ${RECOVERY_FILE}: paste it here.`;
// The same where the person set a passphrase (2026-11-09), and where the asker cannot know whether they did.
const MASTER_HINT = "Type your passphrase for Passwords. Forgot it? Your recovery key, the backup, works here too.";
const EITHER_HINT = `Type your passphrase for Passwords. If you never set one, paste your recovery key, the one Passwords showed once when it was set up (in ${RECOVERY_FILE} if you saved it).`;
// The same two as a service a release behind ends its messages with ("master password" until 2026-11-11), so this
// helper still shows the box they ask for.
const LEGACY_MASTER_HINT = "Type your master password for Passwords. Forgot it? Your recovery key works here too.";
const LEGACY_EITHER_HINT = `Type your master password for Passwords if you set one. Otherwise paste your recovery key, the one Passwords showed once when it was set up (in ${RECOVERY_FILE} if you saved it).`;

const HINTS = { "recovery-key": RECOVERY_HINT, "master-password": MASTER_HINT, either: EITHER_HINT } as const satisfies Readonly<Record<PassphraseAsks, string>>;

// Every hint a service of this release or the one before may end a message with, and what it asks for.
const KNOWN_HINTS: readonly (readonly [string, PassphraseAsks])[] = [
    [MASTER_HINT, "master-password"],
    [LEGACY_MASTER_HINT, "master-password"],
    [EITHER_HINT, "either"],
    [LEGACY_EITHER_HINT, "either"],
    [RECOVERY_HINT, "recovery-key"],
];

/**
 * The one message a passphrase call carries. The door's call has no field for the problem (a helper a release behind
 * would refuse one), so it leads the message, and what is asked for is the hint that ends it.
 */
export const passphraseMessageOf = (notice: PassphraseNotice): string =>
    [notice.problem, notice.message, HINTS[notice.asks ?? "recovery-key"]].filter((part) => part !== undefined).join("\n\n");

/**
 * A passphrase call's message taken apart again (passphraseMessageOf joins it): the problem that leads it, the
 * request's own words, and what is asked for, read from the hint that ends it. The door's call has no field for what is
 * asked: a helper a release behind skips a call it does not parse, so the service would wait out its deadline for
 * nothing. A message ending in no hint this helper knows is asked as the recovery-key box, into which a passphrase opens
 * the vault all the same. The box says the hint in its own few words beside the field (PASSPHRASE_FIELD), so it is
 * dropped here rather than shown as a second paragraph.
 */
export const passphraseNoticeOf = (title: string, message: string): PassphraseNotice => {
    const hint = KNOWN_HINTS.find(([text]) => message === text || message.endsWith(`\n\n${text}`));
    const words = hint === undefined ? message : message.slice(0, Math.max(0, message.length - hint[0].length - 2));
    const [first = "", ...rest] = words.split("\n\n");
    const problem = first.startsWith(PROBLEM_LEAD) ? first : undefined;
    const said = problem === undefined ? words : rest.join("\n\n");
    const asks = hint?.[1] ?? "recovery-key";
    return problem === undefined ? { title, message: said, asks } : { title, message: said, problem, asks };
};

// The recovery key or the person's passphrase (or a passphrase from before recovery keys), asked by the helper; the core
// checks it against the vault, so a helper cannot make one up. What the person typed is read as a recovery key first
// (recovery.ts): a chosen passphrase never reads as one, since the keyring refuses to set one that does.
export const remotePassphrasePrompt =
    (link: HelperLink): PassphrasePrompt =>
    async (notice): Promise<PromptAnswer> => {
        const reply = await link.call({ call: "passphrase", title: notice.title, message: passphraseMessageOf(notice) }, TypedPassphraseSchema, PROMPT_DEADLINE_MS);
        if (reply === undefined) {
            return { kind: "unavailable", reason: link.ready ? "the session helper did not answer" : NO_SESSION };
        }
        return reply.kind === "answered" ? { kind: "answered", passphrase: asRecoveryKey(reply.passphrase) } : reply;
    };

// The type-once box, shown by the helper. What comes back is the person's own typing, which the core treats as a value
// given in, never as a yes to anything else.
export const remoteValuePrompt =
    (link: HelperLink): ValuePrompt =>
    async (notice): Promise<ValueAnswer> => {
        const call: Extract<CallBody<HelperCall>, { call: "value" }> = { call: "value", title: notice.title, message: notice.message, remember: notice.remember };
        if (notice.username !== undefined) {
            call.username = notice.username.value === undefined ? {} : { value: notice.username.value };
        }
        const reply = await link.call(call, TypedValueSchema, PROMPT_DEADLINE_MS);
        return reply ?? { kind: "unavailable", reason: link.ready ? "the session helper did not answer" : NO_SESSION };
    };

// The choice dialog, shown by the helper: which answer the person picked. The pick grants nothing by itself; the core
// then asks the verified yes (Hello, polkit) for what was picked.
export const remoteChoicePrompt =
    (link: HelperLink): ChoicePrompt =>
    async (notice): Promise<ChoiceAnswer> => {
        const reply = await link.call({ call: "choice", title: notice.title, message: notice.message, choices: notice.choices.map(({ id, label }) => ({ id, label })) }, ChosenSchema, PROMPT_DEADLINE_MS);
        return reply ?? { kind: "unavailable", reason: link.ready ? "the session helper did not answer" : NO_SESSION };
    };

// Copy, done by the helper in the person's session, the only place with their clipboard. The helper also keeps the
// time and clears the value then if it is still there (clipboard.ts clearingClipboard), so the value crosses the door once.
export const remoteClipboard = (link: HelperLink): Clipboard => ({
    copy: async (value, clearAfterSeconds): Promise<ClipboardWrite> => {
        const reply = await link.call({ call: "clipboard", value, clearAfterSeconds }, CopiedSchema, CLIPBOARD_DEADLINE_MS);
        return reply ?? { ok: false, reason: link.ready ? "Passwords' session helper did not answer: signing out and in again restarts it." : "Nobody is signed in to copy for." };
    },
});

export const remoteTypist = (link: HelperLink): Typist => ({
    clipboard: remoteClipboard(link),
    inspect: async (place): Promise<Inspected> => {
        const reply = await link.call({ call: "inspect", place }, InspectedSchema, TYPING_DEADLINE_MS);
        return reply ?? { ok: false, reason: link.ready ? "the session helper did not answer" : "no one is signed in to type in" };
    },
    type: async (place, seen, value): Promise<Typed> => {
        const reply = await link.call({ call: "type", place, seen, value }, TypedSchema, TYPING_DEADLINE_MS);
        // Not knowing whether it typed is not knowing whether part of it went in.
        return reply ?? { ok: false, reason: "the session helper did not say whether it typed", partly: true };
    },
});
