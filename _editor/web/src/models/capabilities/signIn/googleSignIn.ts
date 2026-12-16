import { GOOGLE_CONNECT_CHANNEL } from "@intentic/api-contract";
import { messageOr } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { ORPCError } from "@orpc/client";
import { ref } from "vue";
import type { apiClient } from "../../../lib/useApi";
import {
    type CallbackAnswer,
    challengeOf,
    GoogleCallbackSchema,
    type GoogleAccess,
    grantedAccess,
    makeState,
    makeVerifier,
    readCallback,
} from "../googleConnect";
import type { ApprovalWindow, OpenWindow } from "./mcpSignIn";

export interface GoogleGrant {
    readonly email: string;
    readonly access: GoogleAccess;
    readonly token: string;
}

type Consent = { readonly access: GoogleAccess; readonly email: string };
type GoogleCalls = Pick<typeof apiClient.googleConnect, `begin` | `finish`>;

// Google's opener policy can cut the direct path. Both paths carry the same single-use state, and only the
// first answer can resolve the wait. Cancelling also releases the listener if there is never a callback.
const listen = (state: string) => {
    const reply = Promise.withResolvers<CallbackAnswer | undefined>();
    const channel = new BroadcastChannel(GOOGLE_CONNECT_CHANNEL);
    const hear = (event: MessageEvent): void => {
        const told = GoogleCallbackSchema.safeParse(event.data);
        const answer = told.success ? readCallback(told.data, state) : undefined;
        if (answer !== undefined) {
            reply.resolve(answer);
        }
    };
    const onWindow = (event: MessageEvent): void => {
        if (event.origin === window.location.origin) {
            hear(event);
        }
    };
    channel.addEventListener(`message`, hear);
    window.addEventListener(`message`, onWindow);
    const stop = (): void => {
        channel.close();
        window.removeEventListener(`message`, onWindow);
        reply.resolve(undefined);
    };
    return { answer: reply.promise, stop };
};

const refusal = (error: string): string =>
    error === `access_denied` ? t(`capabilities.googleSignInField.cancelledOnGoogle`) : t(`capabilities.googleSignInField.googleRefused`, { error });

const failure = (caught: unknown, finishing: boolean): string => {
    if (finishing) {
        return messageOr(caught, t(`capabilities.googleSignInField.couldntFinish`));
    }
    return caught instanceof ORPCError && caught.code === `NOT_FOUND`
        ? t(`capabilities.googleSignInField.noPlatformClient`)
        : messageOr(caught, t(`capabilities.googleSignInField.couldntStart`));
};

interface Attempt {
    readonly popup: ApprovalWindow;
    stop?: () => void;
}

export const useGoogleSignIn = (calls?: GoogleCalls, open: OpenWindow = (url, target, features) => window.open(url, target, features)) => {
    const phase = ref<`idle` | `waiting` | `finishing`>(`idle`);
    const problem = ref<string>();
    let pending: Attempt | undefined;
    const cancel = (): void => {
        pending?.stop?.();
        if (phase.value === `waiting`) {
            pending?.popup.close();
        }
        pending = undefined;
        phase.value = `idle`;
    };

    const ask = async (attempt: Attempt, { access, email }: Consent, client: GoogleCalls, verifier: string) => {
        const state = makeState();
        const codeChallenge = await challengeOf(verifier);
        if (pending !== attempt) {
            return undefined;
        }
        const { url } = await client.begin({ access, loginHint: email.trim() || undefined, state, codeChallenge });
        if (pending !== attempt) {
            return undefined;
        }
        const callback = listen(state);
        attempt.stop = callback.stop;
        attempt.popup.location.href = url;
        return callback.answer;
    };

    const begin = async (consent: Consent): Promise<GoogleGrant | undefined> => {
        cancel();
        problem.value = undefined;
        // The blank window must open in the click itself. Its destination comes back from the platform later.
        const popup = open(`about:blank`, `_blank`, `popup,width=520,height=680`);
        if (popup === null) {
            problem.value = t(`capabilities.googleSignInField.popupBlocked`);
            return undefined;
        }
        const attempt: Attempt = { popup };
        pending = attempt;
        phase.value = `waiting`;
        try {
            const verifier = makeVerifier();
            const client = calls ?? (await import("../../../lib/useApi.js")).apiClient.googleConnect;
            const answer = await ask(attempt, consent, client, verifier);
            if (answer === undefined || pending !== attempt) {
                return undefined;
            }
            if (`error` in answer) {
                problem.value = refusal(answer.error);
                return undefined;
            }
            phase.value = `finishing`;
            attempt.stop?.();
            delete attempt.stop;
            popup.close();
            const made = await client.finish({ code: answer.code, codeVerifier: verifier });
            return pending === attempt ? { email: made.email, access: grantedAccess(made.scopes), token: made.refreshToken } : undefined;
        } catch (caught) {
            if (pending === attempt) {
                problem.value = failure(caught, phase.value === `finishing`);
            }
            return undefined;
        } finally {
            if (pending === attempt) {
                cancel();
            }
        }
    };
    return { phase, problem, begin, cancel };
};
