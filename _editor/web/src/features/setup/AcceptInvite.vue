<script setup lang="ts">
import { Button, Card, Divider, type IconName, Notice, type NoticeModel } from "@intentic/ui";
import { noticeFrom, noticeOf } from "@intentic/ui/async";
import { noteReload } from "@intentic/ui/reload-reason";
import type { InvitePreview, SignInOptions } from "@intentic/api-contract";
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { apiClient } from "../../lib/useApi";
import { useGoogleReturn } from "../../client/auth/googleReturn";
import { useAuth } from "../../client/auth/useAuth";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { sandboxEntryPath } from "../../models/sandbox/sandboxScreen";
import { toTop } from "../../lib/routes/links";
import { desktopVersion } from "../../app/environments/desktop";
import { inNativeShell } from "../../workbench/window/capacitor";
import EmailCodeSignIn from "../auth/EmailCodeSignIn.vue";
import EntryHeadline from "../auth/entry/EntryHeadline.vue";
import EntryScreen from "../auth/entry/EntryScreen.vue";
import EntryTerms from "../auth/entry/EntryTerms.vue";
import EntryWait from "../auth/entry/EntryWait.vue";
import PhoneSignIn from "../auth/phone/PhoneSignIn.vue";
import { GOOGLE_ONLY, readSignInOptions } from "../auth/signInOptions";
import { onOsScreen } from "../../app/environments/osScreen";
import { waysInHere } from "../../client/auth/waysIn";
import { useT } from "@intentic/ui/i18n";

// Public accept-invite landing for /invite/:token: previews the token without a session, resolves the current session,
// then routes the invitee (sign in as the invited address, accept, into the workspace). Accept is email-locked
// server-side; this page only picks the right prompt for token × session.

const t = useT();

const route = useRoute();
const router = useRouter();
const { user, refresh, signInWithGoogle, signOut } = useAuth();
const sandbox = useSandbox();

const token = String(route.params[`token`]);
const preview = ref<InvitePreview>();
const loading = ref(true);
const previewFailed = ref(false);
const busy = ref(false);
// Said from the first frame to a reader Google's own page sent back without a sign-in.
const googleSaid = useGoogleReturn();
const error = ref<NoticeModel | undefined>(googleSaid === undefined ? undefined : noticeOf(googleSaid, { tone: `warning` }));
// Which ways in the platform offers: an invited address on a domain Google holds no account for signs in with a code. On
// Intentic OS's screen, which has no browser to finish Google in, Google through the reader's phone and the code
// (client/auth/waysIn.ts).
const offered = ref<SignInOptions>(GOOGLE_ONLY);
const options = computed(() => waysInHere(offered.value, onOsScreen()));
// The desktop app's webview or the iOS shell, where the mail's link opens elsewhere and the code is typed instead.
const inApp = desktopVersion() !== undefined || inNativeShell();

onMounted(async () => {
    // Session refresh, token preview and the platform's ways in are independent (none needs a session): resolve them
    // together. The platform answers a bad token in-band, so a preview that throws is an unanswered question, never an
    // invalid invite.
    const [session, previewed, platform] = await Promise.allSettled([refresh(), apiClient.invite.preview({ token }), readSignInOptions()]);
    if (platform.status === `fulfilled`) {
        offered.value = platform.value;
    }
    if (previewed.status === `fulfilled`) {
        preview.value = previewed.value;
    } else {
        previewFailed.value = true;
        error.value = noticeFrom(previewed.reason, t(`setup.acceptInvite.couldntCheckInvite`));
    }
    if (session.status === `rejected`) {
        error.value ??= noticeFrom(session.reason, t(`setup.acceptInvite.couldntCheckSession`));
    }
    loading.value = false;
});

const invitedEmail = computed(() => preview.value?.invitedEmail);
const sandboxName = computed(() => preview.value?.sandboxName);
// States what the invitee's role grants; an absent role falls back to what every tier can do.
const grantSentence = computed<string>(() => {
    switch (preview.value?.tier) {
        case `maintainer`: {
            return t(`setup.acceptInvite.grantMaintainer`);
        }
        case `collaborator`: {
            return t(`setup.acceptInvite.grantCollaborator`);
        }
        case `viewer`: {
            return t(`setup.acceptInvite.grantViewer`);
        }
        case `guest`: {
            return t(`setup.acceptInvite.grantGuest`);
        }
        default: {
            return t(`setup.acceptInvite.grantDefault`);
        }
    }
});
const emailMatches = computed(() => invitedEmail.value !== undefined && user.value?.email.toLowerCase() === invitedEmail.value);

// The single thing to render, derived from the token's state × the current session.
const view = computed(() => {
    if (loading.value) {
        return `loading`;
    }
    if (previewFailed.value) {
        return `unchecked`;
    }
    const status = preview.value?.status ?? `invalid`;
    if (status === `invalid` || status === `expired`) {
        return status;
    }
    if (status === `accepted`) {
        return emailMatches.value ? `open` : `signin`;
    }
    if (!user.value) {
        return `signin`;
    }
    return emailMatches.value ? `accept` : `wrong-account`;
});

// Google is asked which account: the invite is for one address, and a browser with one Google session would answer with
// that one unasked, the wrong account again for a reader who came here to switch from it.
const signIn = async (): Promise<void> => {
    error.value = undefined;
    try {
        await signInWithGoogle(toTop(`invite`, { token }), { chooseAccount: true });
    } catch (err) {
        error.value = noticeFrom(err, t(`auth.useAuth.googleUnreachable`));
    }
};

const accept = async (): Promise<void> => {
    if (busy.value) {
        return;
    }
    busy.value = true;
    error.value = undefined;
    try {
        const { sandboxId } = await apiClient.invite.accept({ token });
        await sandbox.refresh();
        sandbox.select(sandboxId);
        // Into the sandbox the invite names, on its own first screen: the bare address is Home since 2026-10-25.
        await router.push(sandboxEntryPath(sandboxId));
    } catch (err) {
        error.value = noticeFrom(err, t(`setup.acceptInvite.couldntAccept`));
        busy.value = false;
    }
};

// Opening an invite already accepted goes through `accept` as well, which the platform answers again with the sandbox's
// id ("idempotent once accepted"): a plain link to `/` opened whichever sandbox this browser had open last, so a member
// with a sandbox of their own landed there rather than in the one the invite names.

// Signed out, the reader is brought back to this invite to pick a way in as the invited address. By a full load, as every
// sign-out leaves (afterSignOut.ts): a page an account has left asks the platform for nothing more, so on the same one
// the code could not be sent ("Your account changed in another window") and Google's button did nothing (2026-12-24).
const switchAccount = async (): Promise<void> => {
    error.value = undefined;
    try {
        await signOut();
    } catch (err) {
        error.value = noticeFrom(err, t(`auth.useAuth.signOutFailed`));
        return;
    }
    noteReload(`sign-out`);
    globalThis.location.assign(router.resolve(toTop(`invite`, { token })).href);
};

interface OnePress {
    readonly headline: string;
    readonly label: string;
    readonly icon: IconName;
    readonly act: () => Promise<void>;
}

// The states of a reader who is signed in, each answered by one press.
const press = computed<OnePress | undefined>(() => {
    switch (view.value) {
        case `accept`: {
            return {
                headline: t(`setup.acceptInvite.youreInvited`),
                label: t(`setup.acceptInvite.acceptInvitation`),
                icon: `check`,
                act: accept,
            };
        }
        case `open`: {
            return {
                headline: t(`setup.acceptInvite.youreAllSet`),
                label: t(`setup.acceptInvite.openSandbox`),
                icon: `arrow-right`,
                act: accept,
            };
        }
        case `wrong-account`: {
            return {
                headline: t(`setup.acceptInvite.wrongAccount`),
                label: t(`shell.words.switchAccount`),
                icon: `sync`,
                act: switchAccount,
            };
        }
        default: {
            return undefined;
        }
    }
});
</script>

<template>
    <EntryScreen>
        <!-- No card while it loads: nothing is being asked, so there is nothing to put one round. -->
        <EntryWait v-if="view === `loading`">{{ t(`setup.acceptInvite.loadingInvite`) }}</EntryWait>

        <!-- Each of these says it all in its own lines: the link leads nowhere, and only whoever sent it can mend that. -->
        <EntryHeadline v-else-if="view === `invalid`" :beats="[t(`setup.acceptInvite.inviteNotFound`)]">{{ t(`setup.acceptInvite.inviteLinkInvalidRevoked`) }}</EntryHeadline>
        <EntryHeadline v-else-if="view === `expired`" :beats="[t(`setup.acceptInvite.inviteExpired`)]">{{ t(`setup.acceptInvite.inviteLinkExpiredAsk`) }}</EntryHeadline>

        <template v-else-if="view === `signin`">
            <EntryHeadline :beats="[t(`setup.acceptInvite.youreInvited`)]">
                <!-- Method-neutral where a code is offered too; Google's own words where it is the only way in. -->
                <i18n-t v-if="options.email" keypath="setup.acceptInvite.invitedToOpenSandboxAs" scope="global">
                    <template #sandbox><span class="font-medium text-content">{{ sandboxName }}</span></template>
                    <template #email><span class="font-medium text-content wrap-anywhere">{{ invitedEmail }}</span></template>
                </i18n-t>
                <i18n-t v-else keypath="setup.acceptInvite.invitedToOpenSandbox" scope="global">
                    <template #sandbox><span class="font-medium text-content">{{ sandboxName }}</span></template>
                    <template #email><span class="font-medium text-content wrap-anywhere">{{ invitedEmail }}</span></template>
                </i18n-t>
            </EntryHeadline>
            <Card class="mt-7 flex w-full flex-col p-6">
                <Notice v-if="error" :of="error" class="mb-4 text-left" />
                <Button v-if="options.google" :label="t(`auth.words.continueGoogle`)" tier="boring" class="w-full justify-center" @click="signIn">
                    <template #icon><Icon name="google" /></template>
                </Button>
                <!-- Intentic OS's screen, which has no browser: Google on the reader's phone, which brings this invite back. -->
                <PhoneSignIn v-if="options.phone" :destination="route.fullPath" />
                <!-- The invited address, locked: the platform accepts this invite for no other, so no other is offered. -->
                <template v-if="options.email && invitedEmail !== undefined">
                    <Divider v-if="options.google || options.phone" class="my-4" :word="t(`shared.or`)" />
                    <!-- The mail's link comes back to this invite: followed rather than typed, it would otherwise land on Home. -->
                    <EmailCodeSignIn surface="invite" :locked-email="invitedEmail" :in-app="inApp" :google-offered="options.google" :return-to="route.fullPath" />
                </template>
                <!-- The clickwrap, before anything is sent: a first sign-in from here makes the account. -->
                <EntryTerms class="mt-5" />
            </Card>
        </template>

        <!-- One press, and nothing else asked: no card round it. -->
        <template v-else-if="press">
            <EntryHeadline :beats="[press.headline]">
                <i18n-t v-if="view === `accept`" keypath="setup.acceptInvite.invitedToSandboxTo" scope="global">
                    <template #sandbox><span class="font-medium text-content">{{ sandboxName }}</span></template>
                    <template #grant>{{ grantSentence }}</template>
                </i18n-t>
                <i18n-t v-else-if="view === `open`" keypath="setup.acceptInvite.alreadyHaveAccessTo" scope="global">
                    <template #sandbox><span class="font-medium text-content">{{ sandboxName }}</span></template>
                </i18n-t>
                <i18n-t v-else keypath="setup.acceptInvite.inviteIsForButSignedIn" scope="global">
                    <template #invited><span class="font-medium text-content wrap-anywhere">{{ invitedEmail }}</span></template>
                    <template #current><span class="font-medium text-content wrap-anywhere">{{ user?.email }}</span></template>
                </i18n-t>
            </EntryHeadline>
            <Notice v-if="error" :of="error" class="mt-7 w-full text-left" />
            <Button :label="press.label" tier="accent" class="mt-7" :loading="busy" @click="press.act">
                <template #icon><Icon :name="press.icon" /></template>
            </Button>
        </template>

        <!-- Nothing to say about the invite itself; the notice says why. -->
        <Card v-else class="w-full p-6"><Notice v-if="error" :of="error" class="text-left" /></Card>
    </EntryScreen>
</template>
