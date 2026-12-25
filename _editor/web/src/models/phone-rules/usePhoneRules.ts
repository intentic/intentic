import type { PhoneRulesConfig, PhoneRulesState, PhoneSignalRow, PhoneTimeAnswer } from "@intentic/sandbox-contract/schemas/phone-rules";
import type { NoticeModel } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { computed, inject, type InjectionKey, type MaybeRefOrGetter, ref, type ShallowRef, shallowRef, toValue, watch } from "vue";
import { rpcQuery } from "../../client/sandbox/rpcQuery";
import { SandboxHttpError } from "../../client/sandbox/sandboxHttpError";
import { type SandboxRpc, sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { rpcKey } from "../../lib/queryKeys";
import { queryClient } from "../../lib/queryPersistence";

// THE PHONES THE READER MANAGES OR CARRIES, and everything either may do to one, through the daemon's phoneRules routes. One
// list is the only copy: a phone's page, its row on the board and the doors to it all read the same entry, which every
// write answers into and the daemon's `phones` push refreshes (queryKeys.ts).

interface PhoneRulesList {
    readonly phones: PhoneRulesState[];
}

/** The daemon's procedures that change one phone, as its page reaches them. */
export type PhoneRulesApi = Pick<SandboxRpc[`phoneRules`], `save` | `answer` | `endTime` | `time` | `close` | `open` | `recovery`>;

/** Apps to close for a while, as the page asks for it. */
export type NewClosure = Omit<Parameters<PhoneRulesApi[`close`]>[0], `id`>;

/** Where a phone's page sends its changes: the daemon's own procedures, unless a suite provides its own. */
export const PHONE_RULES_API: InjectionKey<PhoneRulesApi> = Symbol(`phone-rules-api`);

const listKey = (): unknown[] => rpcKey(`phoneRules.list`);

const refresh = (): Promise<void> => queryClient.invalidateQueries({ queryKey: listKey() });

const adopt = (state: PhoneRulesState): void => {
    queryClient.setQueryData<PhoneRulesList>(listKey(), (list) =>
        list === undefined ? list : { phones: list.phones.map((phone) => (phone.phone === state.phone ? state : phone)) },
    );
};

/** The phones, for a page about them; its read fails on a sandbox from before phone rules, and says so. */
export function usePhones(options: { readonly enabled?: MaybeRefOrGetter<boolean> } = {}) {
    const { query, loaded } = useSandboxQuery({ ...rpcQuery(`phoneRules.list`), enabled: computed(() => toValue(options.enabled ?? true)) });
    return { loaded, phones: computed<readonly PhoneRulesState[]>(() => query.data.value?.phones ?? []) };
}

/** The phones, for a door that stands somewhere else: nothing at all on a sandbox that does not know them. */
export const usePhoneDoors = (enabled: MaybeRefOrGetter<boolean> = true) =>
    usePhones({ enabled: computed(() => toValue(enabled) && supportsRoute(`phoneRules.list`)) }).phones;

/** One change to a phone's record, made on the record as it stands when it is sent. */
export type ConfigChange = (config: PhoneRulesConfig) => PhoneRulesConfig;

/** A save the daemon refused because the record had moved: what it was made from, what stands now, and the change itself. */
export interface StaleSave {
    readonly before: PhoneRulesConfig;
    readonly now: PhoneRulesConfig;
    readonly change: ConfigChange;
}

const isStale = (error: unknown): boolean => error instanceof SandboxHttpError && error.status === 409;

type Phone = () => PhoneRulesState | undefined;

// The phone as the cache holds it now. The reader's own copy is a render behind, long enough for a save sent right after an
// answer to name the revision before it.
const latest = (phone: Phone): PhoneRulesState | undefined => {
    const shown = phone();
    return queryClient.getQueryData<PhoneRulesList>(listKey())?.phones.find((each) => each.phone === shown?.phone) ?? shown;
};
type Failure = ShallowRef<NoticeModel | undefined>;

/**
 * The saves of one phone's record. A save is a function of the record, shown at once and sent after the one before it has
 * landed: each names the revision it was made from, so two presses in a row would otherwise refuse each other.
 */
const useSaves = (phone: Phone, api: PhoneRulesApi, failure: Failure) => {
    const waiting = shallowRef<readonly ConfigChange[]>([]);
    const stale = shallowRef<StaleSave>();
    let line: Promise<unknown> = Promise.resolve();

    const standing = computed<PhoneRulesConfig | undefined>(() => {
        const stored = latest(phone)?.config;
        return stored === undefined ? undefined : waiting.value.reduce((config, change) => change(config), stored);
    });

    const send = async (change: ConfigChange): Promise<boolean> => {
        const current = latest(phone);
        if (current === undefined) {
            return false;
        }
        try {
            adopt(await api.save({ ...change(current.config), id: current.phone, revision: current.revision }));
            return true;
        } catch (error) {
            if (!isStale(error)) {
                failure.value = noticeFrom(error, t(`phoneRules.page.saveFailed`));
                return false;
            }
            await refresh();
            const now = latest(phone)?.config;
            if (now !== undefined) {
                stale.value = { before: current.config, now, change };
            }
            return false;
        } finally {
            waiting.value = waiting.value.filter((each) => each !== change);
        }
    };

    /** Whether it was kept; a refusal is in `failure`, a record that had moved in `stale`. */
    const save = (change: ConfigChange): Promise<boolean> => {
        failure.value = undefined;
        waiting.value = [...waiting.value, change];
        const sent = line.then(() => send(change));
        line = sent;
        return sent;
    };

    return {
        /** The record as the reader has left it, their unsent changes on it. */
        config: standing,
        saving: computed(() => waiting.value.length > 0),
        stale,
        save,
        settleStale: (keepMine: boolean): void => {
            const ran = stale.value;
            stale.value = undefined;
            if (ran !== undefined && keepMine) {
                void save(ran.change);
            }
        },
    };
};

/** The writes on one phone: its record's saves, and the acts beside them. */
export function usePhoneWrites(phone: Phone) {
    const api = inject(PHONE_RULES_API, sandboxRpc.phoneRules);
    const failure: Failure = shallowRef();

    // Everything but a save: each answers with the phone after it, or leaves its refusal in `failure`.
    const act = async (run: (id: string) => Promise<PhoneRulesState | undefined>, failed: string): Promise<boolean> => {
        const id = phone()?.phone;
        if (id === undefined) {
            return false;
        }
        failure.value = undefined;
        try {
            const state = await run(id);
            if (state === undefined) {
                await refresh();
            } else {
                adopt(state);
            }
            return true;
        } catch (error) {
            failure.value = noticeFrom(error, failed);
            return false;
        }
    };

    return {
        ...useSaves(phone, api, failure),
        failure,
        answer: (ask: string, answer: `give` | `refuse`, minutes?: number): Promise<boolean> =>
            act(
                (id) => api.answer({ id, ask, answer, ...(minutes === undefined ? {} : { minutes }) }),
                t(`phoneRules.page.answerFailed`),
            ),
        endTime: (exception: string): Promise<boolean> =>
            act((id) => api.endTime({ id, exception }), t(`phoneRules.page.endTimeFailed`)),
        close: (closure: NewClosure): Promise<boolean> => act((id) => api.close({ ...closure, id }), t(`phoneRules.page.closeFailed`)),
        open: (closure: string): Promise<boolean> => act((id) => api.open({ id, closure }), t(`phoneRules.page.openFailed`)),
        /** More time on one rule: given at once to whoever manages the phone, asked for by anyone else. */
        time: async (rule: string, minutes: number, why: string): Promise<PhoneTimeAnswer | undefined> => {
            let answer: PhoneTimeAnswer | undefined;
            await act(async (id) => {
                answer = await api.time({ id, rule, minutes, ...(why === `` ? {} : { why }) });
                return undefined;
            }, t(`phoneRules.page.timeFailed`));
            return answer;
        },
        /** The digits that let the phone go, read once for the eyes that asked and kept nowhere. */
        recovery: async (): Promise<string | undefined> => {
            let code: string | undefined;
            await act(async (id) => {
                code = (await api.recovery({ id })).code;
                return undefined;
            }, t(`phoneRules.page.recoveryFailed`));
            return code;
        },
    };
}

// A day or two of an ordinary phone, which is what a reader looks back over before asking for more.
const PAGE = 50;

/** What a phone reported, newest first: a page of it, and older ones on asking. */
export function usePhoneSignals(phone: MaybeRefOrGetter<string>) {
    const input = computed(() => ({ id: toValue(phone), limit: PAGE }));
    const { query, loaded } = useSandboxQuery(rpcQuery(`phoneRules.signals`, input, { unpersisted: true }));
    // The older pages read so far, and where the next one starts; none until one is asked for.
    const older = shallowRef<{ readonly signals: readonly PhoneSignalRow[]; readonly next: number | undefined }>();
    const loadingOlder = ref(false);
    const failure = shallowRef<NoticeModel>();
    watch(
        () => toValue(phone),
        () => {
            older.value = undefined;
            failure.value = undefined;
        },
    );
    const next = computed(() => (older.value === undefined ? query.data.value?.next : older.value.next));
    const signals = computed<readonly PhoneSignalRow[]>(() => {
        const newest = query.data.value?.signals ?? [];
        // A phone that reported since pushed its last lines onto the page after, which was read before it did.
        const shown = new Set(newest.map((signal) => signal.key));
        return [...newest, ...(older.value?.signals ?? []).filter((signal) => !shown.has(signal.key))];
    });
    const loadOlder = async (): Promise<void> => {
        const before = next.value;
        const asked = input.value;
        if (before === undefined || loadingOlder.value) {
            return;
        }
        loadingOlder.value = true;
        failure.value = undefined;
        try {
            const page = await sandboxRpc.phoneRules.signals({ ...asked, before });
            // The page may have gone on to another phone meanwhile, whose history this is not.
            if (asked.id === input.value.id) {
                older.value = { signals: [...(older.value?.signals ?? []), ...page.signals], next: page.next };
            }
        } catch (error) {
            if (asked.id === input.value.id) {
                failure.value = noticeFrom(error, t(`phoneRules.timeline.olderFailed`));
            }
        } finally {
            loadingOlder.value = false;
        }
    };
    return { signals, loaded, hasOlder: computed(() => next.value !== undefined), loadingOlder, loadOlder, failure };
}
