import { KEYRING_GRANT_TTL_MAX_MS, type KeyringPosture } from "@intentic/sandbox-contract/schemas/keyring";

// EVERY "ASK THE PERSON AT THIS COMPUTER" MOMENT goes through one Consent: a release under `each-use`, a typing that
// misses an entry's rules, a value taken in, a widening edit, a pairing, an askpass answer, an upgrade. Each request
// carries a title and a message that name what is asked for, by which sandbox or program, and where the value goes;
// the implementations show exactly that. While the vault is locked a yes counts only together with the vault key the
// person's unlock produced (a Hello signature, or the passphrase), so a prompt nobody answered cannot open anything.
//
// The ways of asking, best first: Windows Hello (consent-windows.ts), the keyring's passphrase in a dialog of the
// platform's own (consent-windows.ts, consent-posix.ts), and a refusal where there is no way to ask. One prompt at a
// time: a second request waits for the first, and is answered "busy" once it has waited as long as a grant lives.

// What a consent needs to open the vault, handed over by the core so the implementation never holds the wraps.
export interface VaultOpener {
    // The vault key for `passphrase`, or undefined when it is not the keyring's.
    readonly withPassphrase: (passphrase: string) => Promise<Buffer | undefined>;
    // The person set a passphrase: the typed box asks for it first, the recovery key still opening it too.
    readonly master?: boolean;
    // Present where the vault is wrapped for Windows Hello.
    readonly hello?: HelloOpener;
}

export interface HelloOpener {
    readonly credential: string;
    readonly challenge: string;
    // The vault key for a Hello signature over `challenge`, or undefined when it is not the pinned credential's or the
    // wrap does not open with it (vault.ts unwrapHello).
    readonly withSignature: (signature: Buffer) => Promise<Buffer | undefined>;
}

export interface ConsentRequest {
    // What is asked, in a few words: "Release GITHUB_TOKEN?".
    readonly title: string;
    // Who asks, for what, and where it goes, in sentences.
    readonly message: string;
    // The vault is locked: the answer must open it.
    readonly unlock: boolean;
    // Absent before setup, when there is nothing to open.
    readonly opener: VaultOpener | undefined;
    // How long to wait for another prompt to close first. Default: as long as a grant lives.
    readonly waitMs?: number;
    // How much the person wants to be asked, where they can say (consent-os.ts), and whether this is a sandbox's signed
    // grant for an entry shared with it.
    readonly posture?: KeyringPosture | undefined;
    readonly granted?: boolean | undefined;
}

export type ConsentRefusal = { readonly ok: false; readonly code: "declined" | "busy" | "locked"; readonly reason: string };

export type ConsentAnswer =
    | {
          readonly ok: true;
          // The vault key the answer produced, when it produced one (Hello's signature, the passphrase). Absent for a
          // plain yes while unlocked (Windows Hello's consent verifier).
          readonly vaultKey: Buffer | undefined;
          // `comfort`: nobody was asked, since it was the person's own doing on the screen (consent-os.ts).
          readonly how: "hello" | "passphrase" | "verified" | "recovery-key" | "comfort";
      }
    | ConsentRefusal;

export type HelloResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly cancelled: boolean; readonly reason: string };

export interface HelloEnrolment {
    // The signature over the challenge, which the Hello wrap's key is derived from.
    readonly signature: Buffer;
    // The credential's public key, X.509 SubjectPublicKeyInfo DER as base64, which hardened mode pins.
    readonly publicKey: string;
}

// Windows Hello as the keyring drives it (consent-windows.ts); a test passes a fake.
export interface HelloDriver {
    // Whether Hello can sign here. `cached`: the last answer will do where asking would wait (a state read must not sit
    // behind a prompt the person has not answered yet).
    readonly available: (options?: { readonly cached?: boolean }) => Promise<boolean>;
    // Create (or replace) the credential and sign `challenge` with it, the person's first gesture at setup.
    readonly enrol: (credential: string, challenge: string, notice: Notice) => Promise<HelloResult<HelloEnrolment>>;
    // Sign `challenge` with the credential: the gesture that unlocks.
    readonly sign: (credential: string, challenge: string, notice: Notice) => Promise<HelloResult<Buffer>>;
    // A yes with Hello's own verifier, which shows `notice.message` itself: for consent while already unlocked.
    readonly verify: (notice: Notice) => Promise<HelloResult<true>>;
}

export interface Notice {
    readonly title: string;
    readonly message: string;
}

export type PromptAnswer =
    | { readonly kind: "answered"; readonly passphrase: string }
    | { readonly kind: "cancelled" }
    // No dialog could be shown here (no display, no prompt program): why, in words.
    | { readonly kind: "unavailable"; readonly reason: string };

// What the typed box asks for: the recovery key; the passphrase (`master-password` on the wire), when the person set one (the recovery key still
// opening it); or either, where the asker cannot know which this vault has (the session helper's sign-in proof).
export type PassphraseAsks = "recovery-key" | "master-password" | "either";

// What the recovery-key box shows: what is asked, and what went wrong with the last try, set apart from the rest.
export interface PassphraseNotice extends Notice {
    // "That did not open Passwords…": the last thing typed was not the key. Absent on a first ask.
    readonly problem?: string | undefined;
    // Absent: the recovery key, as every box asked before master passwords.
    readonly asks?: PassphraseAsks | undefined;
}

// A passphrase dialog of the platform's own.
export type PassphrasePrompt = (notice: PassphraseNotice) => Promise<PromptAnswer>;

/** How every "that was wrong" line starts, so a helper can set one apart from the message it leads (remote.ts). */
export const PROBLEM_LEAD = "That did not open Passwords.";
/** What the box says after a recovery key that did not open the vault. */
export const WRONG_RECOVERY_KEY = `${PROBLEM_LEAD} A recovery key is six groups of five letters and digits.`;
/** What the session helper's sign-in box says after an answer that did not, not knowing which of the two it asked for. */
export const WRONG_PROOF = `${PROBLEM_LEAD} Check it and try again.`;
/** What it says after a passphrase that did not, where the person set one (the field's note already names the recovery key). */
export const WRONG_MASTER_PASSWORD = `${PROBLEM_LEAD} Check your passphrase and try again.`;

// The name the Passwords app saves the recovery key under (its locales' app.first.fileName), so a prompt can say where to look.
export const RECOVERY_FILE = "intentic-passwords-recovery-key.txt";

/**
 * The typed box's field, by what it asks for: its label, one short line under it (where the key is, that the other one
 * works too), and `line`, the same said whole for a dialog with no field label (zenity, kdialog). The box says this
 * itself, so the request's message only has to say why it asks.
 */
export const PASSPHRASE_FIELD = {
    "recovery-key": { label: "Recovery key", note: `Saved as ${RECOVERY_FILE} if you kept it.`, line: `Paste your recovery key (saved as ${RECOVERY_FILE} if you kept it).` },
    "master-password": { label: "Passphrase", note: "Forgot it? Your recovery key works too.", line: "Type your passphrase. Forgot it? Your recovery key works too." },
    either: {
        label: "Passphrase or recovery key",
        note: "Never set a passphrase? Paste your recovery key instead.",
        line: `Type your passphrase, or paste your recovery key if you never set one (saved as ${RECOVERY_FILE}).`,
    },
} as const satisfies Readonly<Record<PassphraseAsks, { readonly label: string; readonly note: string; readonly line: string }>>;

// THE TYPE-ONCE BOX (2026-10-19): the keyring's own dialog asking the person for a value it does not hold yet, for a
// prompt nothing in the vault answers (ssh asking for a password nobody saved, a program's password field, an agent's
// need with no match). What is typed goes to the keyring alone, which answers or types with it and, when `remember` is
// left ticked, keeps it. It is not a consent to anything else: a value typed here is the person's own act.
export interface ValueNotice extends Notice {
    // Whether the "Remember it" box starts ticked: on when the person turned remembering on for the source.
    readonly remember: boolean;
    // A user name to ask for beside the value, prefilled when known.
    readonly username?: { readonly value?: string | undefined } | undefined;
}

export type ValueAnswer =
    | { readonly kind: "answered"; readonly value: string; readonly remember: boolean; readonly username?: string | undefined }
    | { readonly kind: "cancelled" }
    | { readonly kind: "unavailable"; readonly reason: string };

export type ValuePrompt = (notice: ValueNotice) => Promise<ValueAnswer>;

// A CHOICE among a few answers (an agent's need: Allow once, While I'm here, Always, Deny), shown in the keyring's own
// dialog because Windows Hello's and polkit's prompts can say only yes or no. The choice alone grants nothing: the core
// then asks the usual verified yes (Hello, polkit, the recovery key), naming what was chosen, and only both together
// count.
export interface ChoiceNotice extends Notice {
    readonly choices: readonly { readonly id: string; readonly label: string }[];
}

export type ChoiceAnswer = { readonly kind: "chosen"; readonly id: string } | { readonly kind: "cancelled" } | { readonly kind: "unavailable"; readonly reason: string };

export type ChoicePrompt = (notice: ChoiceNotice) => Promise<ChoiceAnswer>;

// What a Consent may carry beside its yes: the type-once box and the choice dialog, where this computer can show them.
export interface ConsentExtras {
    readonly askValue?: ValuePrompt | undefined;
    readonly choose?: ChoicePrompt | undefined;
}

export interface Consent {
    readonly ask: (request: ConsentRequest) => Promise<ConsentAnswer>;
    // Windows Hello, where this computer has it: for `setup`'s enrolment and `state`'s list of ways to unlock.
    readonly hello: HelloDriver | undefined;
    // The type-once box, where this computer can show one (absent: the op that needed it says why it cannot ask).
    readonly askValue?: ValuePrompt | undefined;
    // The choice dialog (absent: a request with choices is asked as a plain yes, which takes the first choice).
    readonly choose?: ChoicePrompt | undefined;
}

const nobodyToAsk = (request: ConsentRequest, reason: string): ConsentRefusal =>
    request.unlock ? { ok: false, code: "locked", reason: `The keyring is locked and ${reason}` } : { ok: false, code: "declined", reason: `Nobody could be asked: ${reason}` };

// How many times a mistyped passphrase is asked again before the request is refused.
const PASSPHRASE_TRIES = 3;

// The passphrase as consent: asked for every time, and checked against the vault, so a yes is a person who knows it.
// While unlocked it is still asked and checked: a dialog any program of this user could click through is not a person.
export const passphraseConsent = (prompt: PassphrasePrompt, extras: ConsentExtras = {}): Consent => ({
    hello: undefined,
    askValue: extras.askValue,
    choose: extras.choose,
    ask: async (request) => {
        const opener = request.opener;
        if (opener === undefined) {
            return nobodyToAsk(request, "the keyring is not set up yet: `intentic-machine keyring setup` sets it up.");
        }
        const asks: PassphraseAsks = opener.master === true ? "master-password" : "recovery-key";
        const wrong = opener.master === true ? WRONG_MASTER_PASSWORD : WRONG_RECOVERY_KEY;
        for (let attempt = 1; attempt <= PASSPHRASE_TRIES; attempt++) {
            const answer = await prompt(attempt === 1 ? { title: request.title, message: request.message, asks } : { title: request.title, message: request.message, problem: wrong, asks });
            if (answer.kind === "cancelled") {
                return { ok: false, code: "declined", reason: "The person at the computer said no." };
            }
            if (answer.kind === "unavailable") {
                return nobodyToAsk(request, `no passphrase prompt could be shown: ${answer.reason}.`);
            }
            const vaultKey = await opener.withPassphrase(answer.passphrase);
            if (vaultKey !== undefined) {
                return { ok: true, vaultKey, how: "passphrase" };
            }
        }
        return { ok: false, code: "declined", reason: `The passphrase was not the keyring's, ${String(PASSPHRASE_TRIES)} times.` };
    },
});

// Windows Hello first, the passphrase when Hello cannot answer: locked, a Hello signature over the vault's challenge
// opens it; unlocked, Hello's consent verifier says yes. A person who cancels Hello is a no, not a reason to ask again.
export const helloConsent = (hello: HelloDriver, fallback: Consent): Consent => ({
    hello,
    askValue: fallback.askValue,
    choose: fallback.choose,
    ask: async (request) => {
        const notice = { title: request.title, message: request.message };
        if (!(await hello.available())) {
            return await fallback.ask(request);
        }
        const opener = request.opener?.hello;
        if (request.unlock) {
            if (opener === undefined) {
                return await fallback.ask(request);
            }
            const signed = await hello.sign(opener.credential, opener.challenge, notice);
            if (!signed.ok) {
                return signed.cancelled ? { ok: false, code: "declined", reason: "The person at the computer said no." } : await fallback.ask(request);
            }
            const vaultKey = await opener.withSignature(signed.value);
            // A signature that opens nothing: the credential was replaced (Hello reset), or the wrap's DPAPI secret did
            // not come back. The passphrase still opens it.
            return vaultKey === undefined ? await fallback.ask(request) : { ok: true, vaultKey, how: "hello" };
        }
        const verified = await hello.verify(notice);
        if (verified.ok) {
            return { ok: true, vaultKey: undefined, how: "verified" };
        }
        return verified.cancelled ? { ok: false, code: "declined", reason: "The person at the computer said no." } : await fallback.ask(request);
    },
});

// One prompt at a time. A request that finds one open waits for it to close, at most `waitMs` (default: as long as a
// grant lives, since a grant's answer is worth nothing later), and is then answered "busy".
export const serialConsent = (inner: Consent, defaultWaitMs: number = KEYRING_GRANT_TTL_MAX_MS): Consent => {
    let tail: Promise<void> = Promise.resolve();
    return {
        hello: inner.hello,
        askValue: inner.askValue,
        choose: inner.choose,
        ask: async (request) => {
            const before = tail;
            let release = (): void => undefined;
            const mine = new Promise<void>((resolve) => {
                release = resolve;
            });
            tail = before.then(async () => await mine);
            let timer: ReturnType<typeof setTimeout> | undefined;
            const late = new Promise<"late">((resolve) => {
                timer = setTimeout(() => resolve("late"), request.waitMs ?? defaultWaitMs);
                timer.unref?.();
            });
            const turn = await Promise.race([before.then(() => "turn" as const), late]);
            clearTimeout(timer);
            if (turn === "late") {
                // The turn still comes; handed straight on, so the requests behind this one are not held for it.
                void before.then(release);
                return { ok: false, code: "busy", reason: "Another prompt is open at the computer: ask again once it is answered." };
            }
            try {
                return await inner.ask(request);
            } finally {
                release();
            }
        },
    };
};
