import type { NoticeModel } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, type ComputedRef } from "vue";
import { daemonVersion, useDaemonSupportEnding } from "../../../../client/sandbox/daemon/useDaemonVersion";
import type { UpdateCardPlan } from "./updateOutcome";

// WHAT THERE IS TO KNOW ABOUT THE VERSION THAT RUNS, as the update card says it (SandboxUpdateCard.vue), before what there
// is to do: support for it ending, a release withdrawn after it shipped, and what the machine last did about it. Each is
// a notice or nothing, with the one action that applies to it.

export interface VersionNotices {
    readonly supportNotice: ComputedRef<NoticeModel | undefined>;
    readonly withdrawnNotice: ComputedRef<NoticeModel | undefined>;
    readonly newsNotice: ComputedRef<NoticeModel | undefined>;
}

export const useVersionNotices = (
    plan: ComputedRef<UpdateCardPlan>,
    actions: { readonly openRollback: () => void; readonly skip: (version: string) => Promise<void> },
): VersionNotices => {
    const t = useT();

    // (2026-12-21) A version a coming release of this app stops serving (useDaemonSupportEnding): said ahead of it, over
    // the update that avoids it, so the raise never meets this sandbox as the too-old page.
    const { ending, plannedFloor } = useDaemonSupportEnding();
    const supportNotice = computed<NoticeModel | undefined>(() =>
        ending.value && plannedFloor !== undefined
            ? {
                  tone: `warning`,
                  title: t(`sandbox.sandboxUpdateCard.supportEndingTitle`, { version: daemonVersion.value ?? `` }),
                  detail: t(`sandbox.sandboxUpdateCard.supportEndingDetail`, { oldest: plannedFloor }),
              }
            : undefined,
    );

    const withdrawnNotice = computed<NoticeModel | undefined>(() => {
        const said = plan.value.withdrawn;
        if (said === undefined) {
            return undefined;
        }
        const notice: NoticeModel = { tone: `warning`, title: said };
        return plan.value.rollbackWhy === `withdrawn`
            ? { ...notice, action: { label: t(`capabilities.hostRecreate.rollBackVerb`), run: actions.openRollback } }
            : notice;
    });

    // What the machine last did. Its one action: skipping a version it gave up on (Try again is the update button
    // itself, relabelled). An update that worked gets none: the way back stays behind "Having trouble?".
    const newsAction = computed<NoticeModel[`action`]>(() => {
        const skippable = plan.value.skippable;
        return skippable === undefined ? undefined : { label: t(`sandbox.sandboxUpdateCard.skipThisVersion`), run: () => void actions.skip(skippable) };
    });
    const newsNotice = computed<NoticeModel | undefined>(() => {
        const news = plan.value.news;
        if (news === undefined) {
            return undefined;
        }
        const said: NoticeModel =
            news.reason === undefined ? { tone: news.tone, title: news.text } : { tone: news.tone, title: news.text, detail: news.reason };
        const action = newsAction.value;
        return action === undefined ? said : { ...said, action };
    });

    return { supportNotice, withdrawnNotice, newsNotice };
};
