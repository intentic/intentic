import type { RepoChanges } from "@intentic/sandbox-contract/schemas/git/git";
import type { IconName, Tip } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { computed, type Ref } from "vue";
import { ahead, behind, syncable, unpublished } from "../../../../models/workspace/push/outgoingWork";
import { useVocabulary } from "../../../../workbench/views/vocabulary";

// THE SYNC PRESS on the Changes panel's bar (ReviewPanel.vue), read off the listed repos: which verb it offers, how many
// commits go each way, what its face, hover and spoken name say.

// The counts as a sentence, for the bar's line when there is nothing to commit and the press stands alone: there it is
// the panel's one piece of news, and a bare "↑ 9" beside a cloud said nothing about what it would send.
const countSentence = (verb: SyncVerb | undefined, out: number, incoming: number): string | undefined => {
    if (verb === undefined) {
        return undefined;
    }
    if (verb === `publish` || (out === 0 && incoming === 0)) {
        return t(`workspace.reviewPanel.outgoingPublish`);
    }
    if (incoming === 0) {
        return t(`workspace.reviewPanel.outgoingPush`, { count: out }, out);
    }
    return out === 0
        ? t(`workspace.reviewPanel.outgoingPull`, { count: incoming }, incoming)
        : t(`workspace.reviewPanel.outgoingSync`, { behind: incoming, ahead: out });
};

// What a sync sends, named in "Pushed …" and "Sending … to the remote": the commits (or the branch), and across how many
// repos. A noun phrase, which each language's sentence around it takes whole.
const sentWhat = (out: number, spread: number): string => {
    const commits = out > 0 ? t(`workspace.reviewPanel.commitCount`, { count: out }, out) : t(`workspace.reviewPanel.thisBranch`);
    return spread > 1 ? t(`workspace.reviewPanel.whatAcrossRepos`, { what: commits, count: spread }, spread) : commits;
};

type SyncVerb = "push" | "pull" | "sync" | "publish";

export const useSyncPress = (scannable: Readonly<Ref<readonly RepoChanges[]>>) => {
    const words = useVocabulary();
    // Shown only for a repo with a remote. `syncable`/`ahead`/`behind`/`unpublished` come from useChanges, so the
    // rail tile and this panel read a repo the same way. No verb reaches a row anymore — see the outgoing block above the
    // list.

    // VSCode's post-commit move: the slot just used to Commit becomes the sync the repos need, once the commit
    // box has nothing left to show. Per-row pills remain the granular control for a set whose repos need different things.
    const syncRepos = computed(() => scannable.value.filter((repo) => syncable(repo) && (ahead(repo) > 0 || behind(repo) > 0 || unpublished(repo))));
    const aheadTotal = computed(() => syncRepos.value.reduce((total, repo) => total + ahead(repo), 0));
    const behindTotal = computed(() => syncRepos.value.reduce((total, repo) => total + behind(repo), 0));
    const toPublish = computed(() => syncRepos.value.some((repo) => unpublished(repo)));
    // Mirrors the row pills so the bar can't contradict them: Pull for incoming-only, Push for outgoing-only,
    // Publish for an unpublished branch alone, Sync when a repo carries both. Mixed publish+outgoing reads Push.
    const syncVerb = computed<SyncVerb | undefined>(() => {
        if (syncRepos.value.length === 0) {
            return undefined;
        }
        if (behindTotal.value > 0) {
            return aheadTotal.value > 0 || toPublish.value ? `sync` : `pull`;
        }
        if (toPublish.value && aheadTotal.value === 0) {
            return `publish`;
        }
        return `push`;
    });
    // Icons match the arrows on the counts the button carries (↑ push, ↓ pull), so the two read as one language. Straight arrows, since the
    // diagonal one means "open elsewhere" across the app.
    // The button's hover (`syncTip`) adds what the label can't: which repos, and the replay caveat when pulling.
    // `running` is the word the status line says while the verb is in flight.
    const SYNC_VERB = computed<
        Record<
            "push" | "pull" | "sync" | "publish",
            { readonly label: string; readonly running: string; readonly icon: "arrow-up" | "arrow-down" | "sync" | "cloud-upload" }
        >
    >(() => ({
        push: { label: words.value.push, running: words.value.pushing, icon: `arrow-up` },
        pull: { label: t(`workspace.reviewPanel.pull`), running: t(`workspace.reviewPanel.pulling`), icon: `arrow-down` },
        sync: { label: words.value.sync, running: words.value.syncing, icon: `sync` },
        publish: { label: words.value.publish, running: words.value.publishing, icon: `cloud-upload` },
    }));
    const syncMeta = computed(() => (syncVerb.value === undefined ? undefined : SYNC_VERB.value[syncVerb.value]));
    // Counts plus the repo spread when more than one is in play; a pure publish has nothing to count.
    const syncSummary = computed<string>(() => {
        const counts = [...(behindTotal.value > 0 ? [`↓${behindTotal.value}`] : []), ...(aheadTotal.value > 0 ? [`↑${aheadTotal.value}`] : [])];
        const spread = syncRepos.value.length > 1 ? t(`workspace.reviewPanel.repos`, { count: syncRepos.value.length }, syncRepos.value.length) : ``;
        const head = counts.length > 0 ? counts.join(` `) : t(`workspace.reviewPanel.noUpstreamYet`);
        return spread === `` ? head : `${head} ${spread}`;
    });
    // The button carries the bare count, as Commit does; its hover says which way each number goes and which repos it
    // spans. The replay caveat rides here too — the one thing about this verb a user can be surprised by.
    const syncTip = computed((): Tip => ({
        title: syncMeta.value?.label ?? words.value.sync,
        rows: [
            ...(aheadTotal.value > 0 ? [{ label: t(`workspace.reviewPanel.notPushed`), value: aheadTotal.value }] : []),
            ...(behindTotal.value > 0 ? [{ label: t(`workspace.reviewPanel.toPull`), value: behindTotal.value }] : []),
            {
                label: t(`workspace.reviewPanel.repoLabel`, {}, syncRepos.value.length),
                value: syncRepos.value.map((repo) => repo.repo).join(`, `),
            },
        ],
        note: behindTotal.value > 0 ? t(`workspace.reviewPanel.rebasesUnlessMerged`) : undefined,
    }));
    // The repos it spans ride the line's hover (syncTip), not the line: in a sidebar their count cut the counts short.
    const syncLine = computed<string | undefined>(() => countSentence(syncVerb.value, aheadTotal.value, behindTotal.value));
    // The line's glyph: which way the reader's own work goes, never the press's ↻, which reads as the head's Refresh.
    const syncLineIcon = computed<IconName>(() => {
        if (aheadTotal.value > 0) {
            return `arrow-up`;
        }
        return behindTotal.value > 0 ? `arrow-down` : `cloud-upload`;
    });
    const syncWhat = (): string => sentWhat(aheadTotal.value, syncRepos.value.length);
    return { syncRepos, aheadTotal, behindTotal, syncVerb, SYNC_VERB, syncMeta, syncSummary, syncLine, syncLineIcon, syncTip, syncWhat };
};
