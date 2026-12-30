<!-- Where a sign-in mail's link lands: one press spends the code it carries. -->
<script setup lang="ts">
import { Button, Card, Notice, type NoticeModel } from "@intentic/ui";
import { noticeFrom, noticeOf } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { z } from "zod";
import { track } from "../../app/analytics";
import { useAuth } from "../../client/auth/useAuth";
import { CODE_LENGTH, codeDigits, EmailCodeError, plausibleAddress } from "../../client/auth/emailCode";
import { toTop } from "../../lib/routes/links";
import { returnPath } from "../../lib/routes/signIn";
import { failureReason } from "./emailCodeEvents";
import EmailCodeSignIn from "./EmailCodeSignIn.vue";
import EntryScreen from "./entry/EntryScreen.vue";

// THE MAIL'S LINK, `/login/confirm?email=…&code=…[&returnTo=…]`, `returnTo` being where the code was asked for (the
// platform writes it only when `returnPath` passes it, and it is read here by the same rule before anything goes there). It never signs in on load: mail scanners fetch every
// link in a message to judge it, and a page that spent the code on a GET would sign the scanner in, or spend the code
// before its reader got here. So it names the address and waits for a press. The values leave the address bar the moment
// the page mounts (kept in memory only), so neither the history, a shared screenshot nor a pasted URL carries a live
// code. The page loads nothing from another origin, and the app's Referrer-Policy (nginx.conf) sends other origins the
// bare origin at most; index.html leaves Google's script off this path for that reason.

const t = useT();
const route = useRoute();
const router = useRouter();
const { signInWithEmailCode } = useAuth();

// What the link carries, as the mail wrote it; a part repeated or missing reads as missing.
const LinkSchema = z.object({
    email: z.string().min(1).optional().catch(undefined),
    code: z.string().min(1).optional().catch(undefined),
});

// Read once, before the address bar is cleared; the route's own query is left alone, which nothing reads again.
const link = LinkSchema.parse(route.query);
const email = link.email?.trim().toLowerCase();
const code = link.code === undefined ? undefined : codeDigits(link.code);
const destination = returnPath(route.query[`returnTo`]);
// A link that lost a part on the way (a mail client that cut it) has nothing to confirm.
const complete = email !== undefined && plausibleAddress(email) && code?.length === CODE_LENGTH;

const state = ref<`ready` | `signing-in` | `refused` | `done`>(`ready`);
const notice = ref<NoticeModel>();

// The router keeps the address it navigated to in the history entry's own state (`current`), so that copy is cleared
// with the bar's: a code left there would ride the tab's history after the page is gone.
const RouterStateSchema = z.looseObject({ current: z.string() });
onMounted(() => {
    const path = globalThis.location.pathname;
    const routerState = RouterStateSchema.safeParse(globalThis.history.state);
    globalThis.history.replaceState(routerState.success ? { ...routerState.data, current: path } : globalThis.history.state, ``, path);
});

const land = async (): Promise<void> => {
    state.value = `done`;
    await router.replace(destination);
};

const confirm = async (): Promise<void> => {
    if (!complete || email === undefined || code === undefined || state.value === `signing-in`) {
        return;
    }
    state.value = `signing-in`;
    notice.value = undefined;
    try {
        await signInWithEmailCode(email, code);
        // The mail's link, counted beside a typed code (emailCodeEvents.ts) and Google (googlePress.ts).
        track(`signin_completed`, { method: `email`, via: `link`, surface: `confirm` });
        await land();
    } catch (error) {
        track(`signin_code_failed`, { surface: `confirm`, stage: `link`, reason: failureReason(error instanceof Error ? error : undefined) });
        // A code this link carried that no longer signs in (spent by the code field, run out, guessed at) is a fresh
        // code away, mailed to the same address; anything else is said in the platform's words, with a retry.
        const spent = error instanceof EmailCodeError && error.refusal !== `failed` && error.refusal !== `rate-limited`;
        notice.value = noticeFrom(error, t(`auth.loginConfirm.linkDidntSignIn`), { tone: `warning` });
        state.value = spent ? `refused` : `ready`;
    }
};

const brokenNotice = noticeOf(t(`auth.loginConfirm.linkIncomplete`), { tone: `warning` });
</script>

<template>
    <EntryScreen>
        <Card class="flex w-full flex-col p-6">
            <!-- A link with a part missing: the sign-in page is where a code can be asked for again. -->
            <template v-if="!complete">
                <Notice :of="brokenNotice" class="text-left" />
                <Button :label="t(`auth.desktopAuthComplete.backToSignIn`)" tier="accent" class="mt-4 self-center" @click="void router.replace(toTop(`login`))" />
            </template>

            <!-- The code is spent: one more mail to the same address, typed here this time. -->
            <template v-else-if="state === `refused`">
                <Notice v-if="notice" :of="notice" class="mb-4 text-left" />
                <EmailCodeSignIn surface="confirm" :locked-email="email" :return-to="destination" @signed-in="land" />
            </template>

            <template v-else>
                <h1 class="text-xl font-semibold tracking-tight text-content">{{ t(`auth.loginConfirm.title`) }}</h1>
                <i18n-t keypath="auth.loginConfirm.signInAs" tag="p" class="mt-2 text-balance text-base text-muted" scope="global">
                    <template #email
                        ><span class="font-semibold text-content wrap-anywhere">{{ email }}</span></template
                    >
                </i18n-t>
                <div role="status">
                    <Notice v-if="notice" :of="notice" class="mt-4 text-left" />
                </div>
                <Button
                    tier="accent"
                    :label="t(`auth.loginConfirm.confirm`)"
                    class="mt-5 w-full justify-center"
                    :loading="state === `signing-in` || state === `done`"
                    @click="confirm"
                >
                    <template #icon><Icon name="sign-in" /></template>
                </Button>
                <!-- The first sign-in makes the account, so the terms stand here as they did where the code was asked for. -->
                <p class="mt-5 text-pretty text-xs text-subtle [&_a]:underline [&_a:hover]:text-content">
                    {{ t(`auth.login.weKeepEmailAddress`) }}
                    <a href="https://intentic.dev/terms/" target="_blank" rel="noopener noreferrer">{{ t(`auth.login.terms`) }}</a
                    >, <a href="https://intentic.dev/acceptable-use/" target="_blank" rel="noopener noreferrer">{{ t(`auth.login.acceptableUsePolicy`) }}</a>
                    {{ t(`auth.login.and`) }}
                    <a href="https://intentic.dev/privacy/" target="_blank" rel="noopener noreferrer">{{ t(`auth.login.privacyPolicy`) }}</a
                    >.
                </p>
                <p class="mt-3 text-xs text-subtle">{{ t(`auth.loginConfirm.notYou`) }}</p>
            </template>
        </Card>
    </EntryScreen>
</template>
