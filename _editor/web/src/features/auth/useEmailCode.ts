import type { NoticeModel } from "@intentic/ui";
import { noticeFrom,useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, type Ref, ref, watch } from "vue";
import { useAuth } from "../../client/auth/useAuth";
import { type EmailCodeSurface, type Track, useEmailCodeEvents } from "./emailCodeEvents";
import { CODE_LENGTH, codeDigits, codeSpent, EmailCodeError, plausibleAddress } from "../../client/auth/emailCode";

// THE EMAILED-CODE SIGN-IN, as one small machine every screen that offers it shares (Login.vue, AcceptInvite.vue,
// LoginConfirm.vue): an address, then the six digits the platform mailed to it. One mail carries one code, offered two
// ways, typed here or followed from the mail's link; either spends it, so a link opened on another device leaves this
// screen holding a code that no longer signs in, and the way on is a fresh one.

// How long a fresh code holds the resend button back: the platform limits how often one address is mailed (HTTP 429),
// and a countdown says so before the refusal does.
export const RESEND_AFTER_MS = 60_000;

export type EmailCodeStep = `address` | `code`;

// The platform's two calls, real by default and handed in by tests.
type EmailCodeAuth = Pick<ReturnType<typeof useAuth>, `sendEmailCode` | `signInWithEmailCode`>;

interface EmailCodeOptions {
    readonly lockedEmail?: Readonly<Ref<string | undefined>>;
    // An account being added beside the one signed in: the sign-in is not taken as this page's (useAuth `afterSignIn`).
    readonly adding?: Readonly<Ref<boolean>>;
    // Google's sign-in is on the same screen: the first send counts whether the address was a Google one.
    readonly googleOffered?: Readonly<Ref<boolean>>;
    readonly surface: EmailCodeSurface;
    // Where the sign-in carries on once it is in: the mail's link goes there too, so a followed link lands where a typed
    // code does (an invite, a desktop app's sign-in with its state and challenge).
    readonly returnTo?: Readonly<Ref<string | undefined>>;
    readonly onSignedIn: () => void | Promise<void>;
    readonly auth?: EmailCodeAuth;
    readonly track?: Track;
}

// The seconds left before another code may be asked for, and the hold a code mailed (or a "wait" refusal) starts.
const useResendCountdown = () => {
    const until = ref<number>();
    const now = useNow(() => until.value !== undefined);
    const seconds = computed(() => (until.value === undefined ? 0 : Math.max(0, Math.ceil((until.value - now.value) / 1000))));
    // Over once it reaches nought, so the clock stops with it rather than ticking for as long as the screen is open.
    watch(seconds, (left) => {
        if (left === 0) {
            until.value = undefined;
        }
    });
    return { seconds, hold: (): void => void (until.value = Date.now() + RESEND_AFTER_MS) };
};

// The code's field, and what a refusal does to what is in it.
const useCodeField = (submit: () => Promise<void>) => {
    const code = ref(``);
    // Six digits typed or pasted are the whole of what this step asks, so the last one submits it.
    const typeCode = (value: string): void => {
        const digits = codeDigits(value);
        // A key past the sixth changes nothing, and sends nothing again.
        if (digits === code.value) {
            return;
        }
        code.value = digits;
        if (code.value.length === CODE_LENGTH) {
            void submit();
        }
    };
    // Whether the refusal spent the code. A wrong one is cleared for the next try: left in the field, the right one added
    // after it was cut back to the same six digits, which every further key sent again until the platform refused the lot
    // (2026-12-24). One the platform never judged (a dropped connection, a rate limit) stays, to be sent again.
    const refused = (error: unknown): boolean => {
        const refusal = error instanceof EmailCodeError ? error.refusal : undefined;
        const spent = refusal !== undefined && codeSpent(refusal);
        if (spent || refusal === `invalid`) {
            code.value = ``;
        }
        return spent;
    };
    return { code, typeCode, refused };
};

export const useEmailCode = (options: EmailCodeOptions) => {
    const t = useT();
    const { sendEmailCode, signInWithEmailCode } = options.auth ?? useAuth();

    const typed = ref(``);
    // The invite's address when there is one: the platform accepts the invite only for it, so no other is offered.
    const address = computed(() => (options.lockedEmail?.value ?? typed.value).trim());
    const step = ref<EmailCodeStep>(`address`);
    // The address the code went to, kept apart from the field so editing it after sending cannot pair the code with
    // another address.
    const sentTo = ref<string>();
    const { code, typeCode, refused } = useCodeField(() => verify());
    const sending = ref(false);
    const verifying = ref(false);
    const notice = ref<NoticeModel>();
    // Whether the last refusal spent the code (wrong too often, run out), so the screen puts "send a new code" first.
    const needsNewCode = ref(false);
    const { seconds: resendInSeconds, hold: holdResend } = useResendCountdown();
    const canSend = computed(() => !sending.value && plausibleAddress(address.value));
    const canResend = computed(() => !sending.value && resendInSeconds.value === 0);
    const canVerify = computed(() => !verifying.value && code.value.length === CODE_LENGTH);
    const events = useEmailCodeEvents(options, () => step.value === `code` && code.value === `` && !verifying.value);

    const mail = async (to: string, stage: `send` | `resend`): Promise<boolean> => {
        sending.value = true;
        notice.value = undefined;
        try {
            await events.mail(stage, to, () => sendEmailCode(to, { returnTo: options.returnTo?.value }));
            sentTo.value = to;
            needsNewCode.value = false;
            code.value = ``;
            holdResend();
            return true;
        } catch (error) {
            notice.value = noticeFrom(error, t(`auth.emailCode.sendFailed`), { tone: `warning` });
            // The platform said wait: the countdown says how long, rather than a button that would be refused again.
            if (error instanceof EmailCodeError && error.refusal === `rate-limited`) {
                holdResend();
            }
            return false;
        } finally {
            sending.value = false;
        }
    };

    const send = async (): Promise<void> => {
        if (!canSend.value) {
            return;
        }
        if (await mail(address.value.toLowerCase(), `send`)) {
            step.value = `code`;
        }
    };

    const resend = async (): Promise<void> => {
        const to = sentTo.value;
        if (to === undefined || !canResend.value) {
            return;
        }
        await mail(to, `resend`);
    };

    const verify = async (): Promise<void> => {
        const to = sentTo.value;
        if (to === undefined || !canVerify.value) {
            return;
        }
        verifying.value = true;
        notice.value = undefined;
        try {
            await events.verify(() => (options.adding?.value === true ? signInWithEmailCode(to, code.value, { adding: true }) : signInWithEmailCode(to, code.value)));
            await options.onSignedIn();
        } catch (error) {
            notice.value = noticeFrom(error, t(`auth.emailCode.signInFailed`), { tone: `warning` });
            needsNewCode.value = refused(error);
        } finally {
            verifying.value = false;
        }
    };

    // Back to the address; the code that went out stays good, but it is the next one this screen will ask for.
    const changeAddress = (): void => {
        step.value = `address`;
        code.value = ``;
        notice.value = undefined;
        needsNewCode.value = false;
        events.reset();
    };

    return {
        typed,
        address,
        step,
        sentTo,
        code,
        sending,
        verifying,
        notice,
        needsNewCode,
        waitedLong: events.waitedLong,
        resendInSeconds,
        canSend,
        canResend,
        canVerify,
        send,
        resend,
        verify,
        typeCode,
        changeAddress,
    };
};
