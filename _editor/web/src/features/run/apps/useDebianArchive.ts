import { APP_LISTING_ID_PATTERN, type ArchiveHit, type ArchiveProblem } from "@intentic/sandbox-contract/schemas/native-apps";
import { activeLocale } from "@intentic/ui/i18n";
import { type InjectionKey, onScopeDispose, reactive, type Ref, ref, watch } from "vue";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { archiveAnswered, archiveAsked, archiveIdle, archiveQueryOf, type ArchiveView } from "./debianArchive";

const WAIT_MS = 300;

export interface DebianArchive {
    readonly view: Ref<ArchiveView>;
    readonly more: () => Promise<void>;
    readonly reading: Ref<boolean>;
    readonly loadProblem: Ref<ArchiveProblem | undefined>;
    readonly hit: (id: string) => ArchiveHit | undefined;
    readonly load: (id: string) => Promise<void>;
}

export const DEBIAN_ARCHIVE: InjectionKey<DebianArchive> = Symbol("debian-archive");

/** Debian's other apps for the open Apps view: a debounced search, and one app opened by its address. */
export const useDebianArchive = (search: Ref<string>, place: Ref<string | undefined>): DebianArchive => {
    const view = ref<ArchiveView>(archiveIdle());
    const reading = ref(false);
    const loadProblem = ref<ArchiveProblem | undefined>(undefined);
    const remembered = reactive(new Map<string, ArchiveHit>());
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let loadingId: string | undefined;

    const stop = (): void => {
        if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
        }
    };
    onScopeDispose(stop);

    const readPage = async (q: string, previous: ArchiveView): Promise<void> => {
        const mine = generation;
        view.value = { ...previous, pending: true, problem: undefined };
        try {
            const answer = await sandboxRpc.nativeApps.archive({ q, lang: activeLocale.value, offset: previous.hits.length });
            if (mine !== generation) {
                return;
            }
            if (answer.problem === undefined) {
                for (const found of answer.hits) {
                    remembered.set(found.listing.id, found);
                }
            }
            view.value = archiveAnswered(answer, previous);
        } catch {
            if (mine === generation) {
                view.value = archiveAnswered({ hits: [], problem: "unread" }, previous);
            }
        }
    };

    const queryNow = () => archiveQueryOf(search.value, place.value, supportsRoute("nativeApps.archive"));
    const more = async (): Promise<void> => {
        const query = queryNow();
        const previous = view.value;
        if (query !== undefined && !previous.pending && previous.hits.length < previous.total) {
            await readPage(query.q, previous);
        }
    };

    watch(
        () => [search.value, place.value, supportsRoute("nativeApps.archive"), activeLocale.value] as const,
        () => {
            generation += 1;
            stop();
            const query = queryNow();
            if (query === undefined) {
                view.value = archiveIdle();
                return;
            }
            view.value = archiveAsked();
            timer = setTimeout(() => {
                timer = undefined;
                void readPage(query.q, archiveIdle());
            }, WAIT_MS);
        },
        { immediate: true },
    );

    const load = async (id: string): Promise<void> => {
        if (loadingId === id || remembered.has(id) || !APP_LISTING_ID_PATTERN.test(id) || !supportsRoute("nativeApps.archive")) {
            return;
        }
        loadingId = id;
        reading.value = true;
        loadProblem.value = undefined;
        try {
            const answer = await sandboxRpc.nativeApps.archive({ id, lang: activeLocale.value });
            if (loadingId !== id) {
                return;
            }
            if (answer.problem !== undefined) {
                loadProblem.value = answer.problem;
                return;
            }
            const found = answer.hits.find((item) => item.listing.id === id);
            if (found !== undefined) {
                remembered.set(id, found);
            }
        } catch {
            if (loadingId === id) {
                loadProblem.value = "unread";
            }
        } finally {
            if (loadingId === id) {
                loadingId = undefined;
                reading.value = false;
            }
        }
    };

    return { view, more, reading, loadProblem, hit: (id) => remembered.get(id), load };
};
