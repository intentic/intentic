import type { SandboxSilence, SandboxSummary } from "@intentic/api-contract";
import { usePoll } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { homePath, page } from "@intentic/sandbox-contract/app-routes";
import { ref, watch } from "vue";
import type { Router } from "vue-router";
import { desktopNotices, postDesktopNotice, withdrawDesktopNotice } from "../../app/environments/desktopNotices";
import { useAuth } from "../../client/auth/useAuth";
import { directMode } from "../../client/directory/directState";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { toInside } from "../../lib/routes/links";
import { apiClient } from "../../lib/useApi";
import { windowRole } from "../../lib/windows/windowRole";
import { readerHere } from "../../workbench/browser-tab/readerHere";
import { hold } from "../../workbench/notifications/notifications";

/* A SANDBOX THE PLATFORM GAVE UP ON (2026-12-31; api sandbox/silence/), where no push reaches: the card of an open window,
 * and the desktop app's own notification while its reader is elsewhere, with its return. The words are the message's own.
 * The open sandbox has its outage card already (sandboxOutage.ts), which says more, so its card is not drawn here. */

export interface Silence extends Pick<SandboxSilence, `tag` | `title` | `body`> {
    /** Every sandbox of this account told of under that tag: those lost with one computer are one message. */
    readonly sandboxes: readonly string[];
}

/** What the list says of silent sandboxes, one entry a message. Pure. */
export const silencesOf = (rows: readonly Pick<SandboxSummary, `id` | `silence`>[]): readonly Silence[] => {
    const said = new Map<string, Silence>();
    for (const { id, silence } of rows) {
        if (silence !== undefined && silence !== null) {
            const { tag, title, body } = silence;
            said.set(tag, { tag, title, body, sandboxes: [...(said.get(tag)?.sandboxes ?? []), id] });
        }
    }
    return [...said.values()];
};

/** The one with a card: not put away, and not about the open sandbox alone. Pure. */
export const silenceShown = (silences: readonly Silence[], open: string | undefined, putAway: ReadonlySet<string>): Silence | undefined =>
    silences.find(({ tag, sandboxes }) => !putAway.has(tag) && sandboxes.some((id) => id !== open));

const pathOf = ({ sandboxes: [only, ...more] }: Silence): string =>
    only === undefined || more.length > 0 ? homePath() : toInside(only, page.sandboxSettings());

// The list is read as the reader moves about, which nobody does in an app left in the tray.
const LOOK_MS = 3 * 60_000;

const tellDesktopOf = (silences: () => readonly Silence[]): void => {
    if (!desktopNotices() || windowRole !== `main`) {
        return;
    }
    const { user } = useAuth();
    const { refresh } = useSandbox();
    // allow(product-polling): the platform pushes nothing to a page, and the sandbox it is about has no stream left; the desktop app alone, whose window no push reaches
    usePoll({
        everyMs: LOOK_MS,
        check: async () => {
            if (user.value !== null && user.value !== undefined && !directMode.value) {
                // a list that cannot be read is the next look's.
                await refresh().catch(() => undefined);
            }
        },
    }).start();
    // Every message seen, and those of them this page put a notification up for.
    const seen = new Map<string, Silence>();
    const posted = new Set<string>();
    watch(
        silences,
        (now) => {
            for (const silence of now) {
                if (!seen.has(silence.tag) && !readerHere.value) {
                    posted.add(silence.tag);
                    postDesktopNotice({ key: silence.tag, kind: `asks`, title: silence.title, body: silence.body, path: pathOf(silence), silent: false });
                }
                seen.set(silence.tag, silence);
            }
            for (const [tag, silence] of seen) {
                if (now.some((one) => one.tag === tag)) {
                    continue;
                }
                seen.delete(tag);
                if (posted.delete(tag)) {
                    void sayBack(silence);
                }
            }
        },
        { immediate: true },
    );
};

// In its place, how long it was away; a reader who is here sees it.
const sayBack = async (silence: Silence): Promise<void> => {
    // without the words there is still nothing silent, so what stood there goes.
    const words = readerHere.value ? undefined : await apiClient.sandbox.silenceNotice({ tag: silence.tag }).catch(() => undefined);
    if (words?.quiet !== true) {
        withdrawDesktopNotice(silence.tag);
        return;
    }
    postDesktopNotice({ key: silence.tag, kind: `finished`, title: words.title, body: words.body, path: pathOf(silence), silent: true });
};

export const holdSandboxSilence = (router: Router): void => {
    const { sandboxes, activeSandboxId } = useSandbox();
    const silences = (): readonly Silence[] => silencesOf(sandboxes.value);
    const putAway = ref<ReadonlySet<string>>(new Set());
    hold(`sandbox-silence`, () => {
        const silence = silenceShown(silences(), activeSandboxId.value, putAway.value);
        if (silence === undefined) {
            return undefined;
        }
        return {
            kind: `condition`,
            tone: `warning`,
            title: silence.title,
            detail: silence.body,
            actions: [
                {
                    label: t(`shell.notificationSources.seeHowItStands`),
                    tier: `boring` as const,
                    run: async () => {
                        await router.push(pathOf(silence));
                    },
                },
            ],
            dismiss: () => {
                putAway.value = new Set([...putAway.value, silence.tag]);
            },
        };
    });
    tellDesktopOf(silences);
};
