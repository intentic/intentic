import { RECOVERY_FILE } from "../consent/consent.js";
import type { KeyringOp, KeyringResponse } from "../protocol.js";
import type { Challenge } from "./door.js";
import { NO_SESSION } from "./remote.js";

// When the session helper asks a person to prove they are at this computer. Not at sign-in (2026-12-21): a prompt at
// every start of the computer, before anything needed one, was the one thing people saw of Passwords. It asks when a
// request through this helper first needs a person and was answered "nobody is signed in to ask", and that request
// waits for the proof and goes again (helper.ts runSession), so the person proves once and sees what they asked for.
// A proof the person turned down (Cancel, or the box closing unanswered while nobody was there) is NOT asked again on a
// timer: that put a recovery-key box up every two minutes, and a box nobody saw failed silently on a loop. It is asked
// again only at the next such request.
//
// A helper waiting like that still looks again, without asking anyone, when the service behind the door is a new one
// (2026-11-08). Starting Passwords over restarts the service with no vault, whose challenge needs nobody; a helper that
// slept through it was not there when setup ran, so Windows Hello was never enrolled and the new vault opened with the
// recovery key alone, asked for at every sign-in and every yes.

/** Why a waiting helper woke: a request needed a person, or the service behind the door restarted. */
export type Wake = "wanted" | "restarted";

export class ProofGate {
    #proven = false;
    #wanted = false;
    #restarted = false;
    #away = false;
    #wake: (() => void) | undefined;
    // Requests waiting for this session's proof (whenProven): told true once it is in, false once it gave up.
    readonly #waiting = new Set<(proven: boolean) => void>();

    /** Whether the service has let this helper in, so prompts and typing reach this session. */
    get proven(): boolean {
        return this.#proven;
    }

    /** Whether the helper is waiting for the person's desktop before it asks (helper.ts untilDesktop): nobody to tell to look. */
    get away(): boolean {
        return this.#away;
    }

    markAway(away: boolean): void {
        this.#away = away;
    }

    /** The service's verdict on this helper's proof, or the link to it lost (false). */
    settle(proven: boolean): void {
        this.#proven = proven;
        if (proven) {
            // Whatever wanted a person has one now.
            this.#wanted = false;
            this.#tell(true);
        }
    }

    /** The helper stopped asking for now (turned down, or no answer it could use): whatever waits on it goes unproven. */
    gaveUp(): void {
        this.#tell(false);
    }

    #tell(proven: boolean): void {
        for (const told of this.#waiting) {
            told(proven);
        }
        this.#waiting.clear();
    }

    /** True once this session is proven, at once if it is; false when the helper gave up, or after `deadlineMs`. */
    async whenProven(deadlineMs: number): Promise<boolean> {
        if (this.#proven) {
            return true;
        }
        let told: ((proven: boolean) => void) | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            return await new Promise<boolean>((resolve) => {
                told = resolve;
                this.#waiting.add(resolve);
                timer = setTimeout(() => resolve(false), deadlineMs);
            });
        } finally {
            clearTimeout(timer);
            if (told !== undefined) {
                this.#waiting.delete(told);
            }
        }
    }

    /**
     * After a proof turned down: resolves once something needs a person here (`want`) or the service restarted
     * (`restarted`), at once if either already happened. A need wins over a restart: only a need may ask the person.
     */
    async whenWanted(): Promise<Wake> {
        if (!this.#wanted && !this.#restarted) {
            await new Promise<void>((resolve) => {
                this.#wake = resolve;
            });
        }
        const why: Wake = this.#wanted ? "wanted" : "restarted";
        this.#wanted = false;
        this.#restarted = false;
        this.#wake = undefined;
        return why;
    }

    /** The door names a different service now (a reset or an update restarted it): look at what it asks, asking nobody. */
    restarted(): void {
        this.#restarted = true;
        this.#wake?.();
    }

    /** A request needed a person: ask this session to prove itself again. */
    want(): void {
        this.#wanted = true;
        this.#wake?.();
    }
}

/** Whether `answer` is the service saying no helper was there to ask: what makes the helper ask for its proof again. */
export const neededPerson = (answer: KeyringResponse<KeyringOp>): answer is Extract<KeyringResponse<KeyringOp>, { ok: false }> => !answer.ok && answer.refusal.includes(NO_SESSION);

/** What the person reads instead, once the helper has put its proof box up: where to look, and what to do after. */
export const proofAsked = (method: Challenge["method"] | undefined): string =>
    method === "passphrase"
        ? `Passwords is asking for your passphrase, or your recovery key if you have not set one, in a window on this computer's screen. The recovery key is the XXXXX-XXXXX-… key shown when Passwords was set up (saved as ${RECOVERY_FILE} if you kept the file). Type one of them there, then try again.`
        : "Passwords is asking you to confirm it is you, in a window on this computer's screen. Do that, then try again.";
