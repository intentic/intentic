import { type EmbedEndpoint, EmbedError, solveProofOfWork } from "@intentic/sandbox-contract/embed";
import type { WidgetConfig } from "../../widget-wire.js";
import { solveTurnstile } from "../challenge.js";
import { renderGoogleSignIn } from "../identity.js";
import { type DoorError, fetchChallenge, isUnreachable, type Tokens } from "../transport.js";
import type { Words } from "./words.js";

/* WHAT A NEW CONVERSATION CLEARS BEFORE IT IS HEARD: who is writing, where the site asks (Google's own button), and that it is
   a person (Cloudflare's check, or a sum this browser does by itself and nobody sees). Asked for once there is something to
   send, and started with the first letter of it; until 2026-12-31 a chat held its composer shut for them as it opened, which
   everybody who only wanted to look then waited for. */

/** A gate this page cannot get past, in the visitor's words: asked again, it stands. */
export class GateError extends Error {}

export interface GateView {
    /** Where a third party's frame goes: in the page's own document, shown in the panel. */
    readonly target: HTMLElement;
    readonly show: (note: string) => void;
    readonly hide: () => void;
}

export interface Gates {
    /** Something is about to be sent: what takes time is started on. */
    readonly prime: () => void;
    /** What to send it with; answers once the visitor has done their part. */
    readonly tokens: () => Promise<Tokens>;
    /** The sandbox took something of this conversation: it is past its check. */
    readonly passed: () => void;
    /** The door turned what it was sent with away. Whether there is another to be had. */
    readonly refused: (error: DoorError) => boolean;
    readonly reset: (cleared: boolean) => void;
}

export interface GatesHost {
    readonly config: WidgetConfig;
    readonly endpoint: EmbedEndpoint;
    readonly words: Words;
    readonly conversationId: () => string;
    readonly view: () => GateView;
}

type Check = Pick<Tokens, "turnstileToken" | "powNonce">;

export const createGates = ({ config, endpoint, words, conversationId, view }: GatesHost, cleared: boolean): Gates => {
    let isCleared = cleared;
    let signing: Promise<string> | undefined;
    let checking: Promise<Check> | undefined;
    // Turned away twice in a row, it is no longer a proof that ran out.
    let turnedAway = 0;

    const signIn = async (): Promise<string> => {
        const { target, show, hide } = view();
        const { googleClientId } = config;
        if (googleClientId === undefined) {
            show(words.signInUnset);
            // the site's to finish: nothing the visitor does here gets them past it
            return new Promise(() => undefined);
        }
        show(words.signIn);
        try {
            return (await renderGoogleSignIn(target, googleClientId)).idToken;
        } catch {
            // the page's network or its policy kept Google out
            throw new GateError(words.checkFailed);
        } finally {
            hide();
        }
    };
    const check = async (): Promise<Check> => {
        if (config.antiBot === "off") {
            return {};
        }
        if (config.antiBot === "pow") {
            if (crypto.subtle === undefined) {
                throw new GateError(words.insecure);
            }
            const challenge = await fetchChallenge(endpoint, conversationId()).catch((error: unknown) => {
                // A sandbox that is off is asked again; one that says no has said it.
                throw error instanceof EmbedError && !isUnreachable(error) ? new GateError(words.checkFailed) : error;
            });
            return { powNonce: await solveProofOfWork(challenge, words.insecure) };
        }
        const { target, show, hide } = view();
        if (config.turnstileSiteKey === undefined) {
            show(words.checkUnset);
            return new Promise(() => undefined);
        }
        show(words.check);
        try {
            return { turnstileToken: await solveTurnstile(target, config.turnstileSiteKey) };
        } catch {
            // Cloudflare's own words are for the site's owner
            throw new GateError(words.checkFailed);
        } finally {
            hide();
        }
    };

    // Held as a promise, so whoever asks while one is under way gets the same one; a failed one is asked for again.
    const signedIn = async (): Promise<string | undefined> => {
        if (config.access !== "google") {
            return undefined;
        }
        signing ??= signIn();
        try {
            return await signing;
        } catch (error) {
            signing = undefined;
            throw error;
        }
    };
    const checked = async (): Promise<Check> => {
        if (isCleared) {
            return {};
        }
        checking ??= check();
        try {
            return await checking;
        } catch (error) {
            checking = undefined;
            throw error;
        }
    };

    return {
        prime: () => {
            // Google's button waits for the message itself: it asks something of the visitor.
            if (config.antiBot === "pow" && config.access !== "google") {
                // said when the message is sent, if it still stands in its way
                void checked().catch(() => undefined);
            }
        },
        tokens: async () => {
            const who = await signedIn();
            return { idToken: who, ...(await checked()) };
        },
        passed: () => {
            isCleared = true;
            turnedAway = 0;
        },
        refused: ({ code }) => {
            if ((code !== "bots" && code !== "signin") || turnedAway > 1) {
                return false;
            }
            turnedAway += 1;
            if (code === "signin") {
                signing = undefined;
            } else {
                isCleared = false;
                checking = undefined;
            }
            return true;
        },
        reset: (next) => {
            isCleared = next;
            checking = undefined;
            turnedAway = 0;
        },
    };
};
