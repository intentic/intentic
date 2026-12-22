import { type MaybeRefOrGetter, computed, toValue } from "vue";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { supportsRoute } from "../../client/sandbox/useDaemonRoutes";
import { floorUnlessPushed } from "../../client/sandbox/daemon/runtimePushes";
import { useTier } from "../../client/sandbox/useTier";
import { keepWithinSandbox, S2S_ATTESTATIONS, S2S_CONTACTS, S2S_ME, S2S_OUTBOX, S2S_TASKS, S2S_THREAD, S2S_THREADS, S2S_TYPING } from "../../lib/queryKeys";
import { queryClient, UNPERSISTED } from "../../lib/queryPersistence";
import { useWaitingLinkTasks } from "../sandbox/useInboundLinks";
import { useMessagesApi } from "./messagesApi";
import { messagesBadge, unreadThreads, waitingTasks } from "./messagesView";

// The Messages page's reads, each one shared cache entry: the rail tile's badge, the sandbox's attention and the page read
// the same threads. The daemon pushes the `messages` domain the moment a message or a contact moves (runtime-state.ts),
// which reads every one of them again at once; a daemon that does not push it is read every half minute instead
// (floorUnlessPushed). A guest is never shown a thread (the daemon floors them at viewer), and a daemon from before contacts serves
// none of these routes, which leaves the tab out rather than drawing it broken.

const THREADS_REFRESH_MS = 30_000;

/** Whether the daemon serves messages at all: an older one leaves the Messages page and its tile out. */
export const messagesServed = (): boolean => supportsRoute(`messages.threads`);

/** The threads the daemon shows the reader, and the contact requests waiting on a person. */
export const useThreads = (enabled: MaybeRefOrGetter<boolean> = true) => {
    const api = useMessagesApi();
    const { isGuest } = useTier();
    const { query, loaded } = useSandboxQuery({
        queryKey: S2S_THREADS.of(),
        queryFn: () => api.threads(),
        enabled: computed(() => toValue(enabled) && !isGuest.value && messagesServed()),
        // allow(product-polling): only for a daemon that does not push `messages` (floorUnlessPushed); none otherwise
        refetchInterval: computed(() => floorUnlessPushed(`messages`, THREADS_REFRESH_MS)),
    });
    const threads = computed(() => query.data.value?.threads ?? []);
    return {
        loaded,
        threads,
        /** The list as the daemon answered it, or none before it has. */
        list: computed(() => query.data.value),
        requests: computed(() => query.data.value?.requests ?? 0),
        /** Threads with something unread: what the sandbox's attention counts. */
        unread: computed(() => unreadThreads(threads.value)),
    };
};

/**
 * The tasks contacts handed this sandbox, as the daemon shows them to the reader (cut to the contacts they may use), and
 * those waiting for the owner's Allow. Read again with the threads: on the push that says one arrived, and on the same
 * floor; a daemon from before contact tasks serves no list, and its Contacts part draws none.
 */
export const useContactTasks = (enabled: MaybeRefOrGetter<boolean> = true) => {
    const api = useMessagesApi();
    const { isGuest } = useTier();
    const { query, loaded } = useSandboxQuery({
        queryKey: S2S_TASKS.of(),
        queryFn: async () => (await api.tasks()).tasks,
        enabled: computed(() => toValue(enabled) && !isGuest.value && supportsRoute(`contacts.tasks`)),
        // allow(product-polling): only for a daemon that does not push `messages` (floorUnlessPushed); none otherwise
        refetchInterval: computed(() => floorUnlessPushed(`messages`, THREADS_REFRESH_MS)),
    });
    const tasks = computed(() => query.data.value ?? []);
    return { loaded, tasks, waiting: computed(() => waitingTasks(tasks.value)) };
};

/** What the Messages tile is badged with: threads with something unread, contact requests and contacts' tasks waiting. */
export const useMessagesBadges = () => {
    const { list } = useThreads();
    const { tasks } = useContactTasks();
    // Tasks an older sandbox handed over on its link wait on the same page (Older sandboxes), so they count here too.
    const { canShip } = useTier();
    const olderWaiting = useWaitingLinkTasks(canShip);
    return { tab: computed(() => messagesBadge(list.value, tasks.value) + olderWaiting.value) };
};

/**
 * Every thread with one contact, each with its messages, while its conversation is open: the Messages page's timeline
 * (conversations.ts `timelineOf`). Keyed by the threads it reads, so a thread the contact or a send opened is read in
 * with the rest; what was drawn stays until then, for the same contact only.
 */
export const useConversation = (partner: MaybeRefOrGetter<string | undefined>) => {
    const api = useMessagesApi();
    const { threads, list } = useThreads();
    const summaries = computed(() => threads.value.filter((thread) => thread.contact === toValue(partner)));
    const ids = computed(() => summaries.value.map((thread) => thread.id).toSorted());
    const key = computed(() => S2S_THREAD.of(`partner`, toValue(partner), ids.value.join(`,`)));
    const { query, loaded } = useSandboxQuery({
        queryKey: key,
        queryFn: () => Promise.all(ids.value.map((id) => api.thread(id))),
        enabled: computed(() => toValue(partner) !== undefined && list.value !== undefined),
        // allow(product-polling): only for a daemon that does not push `messages` (floorUnlessPushed); none otherwise
        refetchInterval: computed(() => floorUnlessPushed(`messages`, THREADS_REFRESH_MS)),
        placeholderData: keepWithinSandbox(key, (asked) => asked[2]),
    });
    return { loaded, summaries, threads: computed(() => query.data.value ?? []) };
};

/**
 * The contacts somebody is writing at now, as the daemon heard it a moment ago. Read again on its own push alone, and
 * never kept between visits: a daemon that does not push it is not asked over and over for what is gone in seconds.
 */
export const useWriting = () => {
    const api = useMessagesApi();
    const { isGuest } = useTier();
    const { query } = useSandboxQuery({
        queryKey: S2S_TYPING.of(UNPERSISTED),
        queryFn: async () => (await api.typing()).contacts,
        enabled: computed(() => !isGuest.value && supportsRoute(`messages.typing`)),
    });
    return computed((): ReadonlySet<string> => new Set(query.data.value));
};

export const useContacts = (enabled: MaybeRefOrGetter<boolean> = true) => {
    const api = useMessagesApi();
    const { query, loaded } = useSandboxQuery({
        queryKey: S2S_CONTACTS.of(),
        queryFn: async () => (await api.contacts()).contacts,
        enabled: computed(() => toValue(enabled) && supportsRoute(`contacts.list`)),
    });
    return { loaded, contacts: computed(() => query.data.value ?? []) };
};

/** This sandbox's own identity, read only by a maintainer, whom the daemon answers it to. */
export const useMe = (enabled: MaybeRefOrGetter<boolean>) => {
    const api = useMessagesApi();
    const { query, loaded } = useSandboxQuery({
        queryKey: S2S_ME.of(),
        queryFn: () => api.me(),
        enabled: computed(() => toValue(enabled) && supportsRoute(`identity.view`)),
    });
    return { loaded, me: computed(() => query.data.value) };
};

/**
 * What other sandboxes vouched for and this identity carries, read only by a maintainer, whom the daemon answers it to; a
 * daemon from before attestations serves no list, and nothing about them is drawn.
 */
export const useAttestations = (enabled: MaybeRefOrGetter<boolean>) => {
    const api = useMessagesApi();
    const { query, loaded } = useSandboxQuery({
        queryKey: S2S_ATTESTATIONS.of(),
        queryFn: async () => (await api.attestations()).attestations,
        enabled: computed(() => toValue(enabled) && attestationsServed()),
    });
    return { loaded, attestations: computed(() => query.data.value ?? []) };
};

/** Whether the daemon carries attestations at all. */
export const attestationsServed = (): boolean => supportsRoute(`identity.attestations`);

// By the family's own prefix: a thread's key carries its id before the sandbox's, so `of()` would not reach it. Only the
// entries something draws are read again, which is the active sandbox's.
const stale = async (families: readonly { readonly every: readonly string[] }[]): Promise<void> => {
    await Promise.all(families.map((family) => queryClient.invalidateQueries({ queryKey: [...family.every] })));
};

/** After a send, a read, a delete or a take: the threads, the open thread and the outbox, read again by whoever draws them. */
export const threadsChanged = (): Promise<void> => stale([S2S_THREADS, S2S_THREAD, S2S_OUTBOX]);

/** After a contact was added, accepted, re-granted, blocked or removed: the contacts, and the threads' badge with them. */
export const contactsChanged = (): Promise<void> => stale([S2S_CONTACTS, S2S_THREADS]);

/** After a contact's waiting task was allowed or declined: the tasks, and the badges they count into. */
export const tasksChanged = (): Promise<void> => stale([S2S_TASKS]);

/** After the identity changed (a domain, a rotation, a recovery, an attestation added or removed). */
export const identityChanged = (): Promise<void> => stale([S2S_ME, S2S_ATTESTATIONS]);
