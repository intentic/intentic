import type { InviteDelivery, InviteRecord } from "@intentic/api-contract";
import { type AccessEnded, type ManageRight, MemberConflictSchema, type MemberGrant } from "@intentic/sandbox-contract/schemas/members";
import { clipboardOf, type NoticeModel } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { sandboxScopeGuard } from "@intentic/extension-api";
import { computed, type ComputedRef, effectScope, ref, type Ref, watch } from "vue";
import { grantMember, revokeMember } from "../../../../client/sandbox/useMembers";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { apiClient } from "../../../../lib/useApi";
import { autosave, type ClashNote, forgetAutosave } from "../../../../workbench/autosave/autosave";
import { type Held, type Landed, type Standing, writeOnRevision } from "../../../../workbench/autosave/revisionWrite";
import { operationRunning, type RunOptions, useOperation } from "../../../../workbench/operations/operations";
import { type AccessDraft, draftGrant, draftOf, draftProblem } from "../accessGrant";
import { useRoleReach } from "../useRoleReach";

// THE ROSTER WRITES ARE THE SANDBOX'S, NOT THE PEOPLE TAB'S. An invite, a resend, a re-grade and a revoke are each two
// writes (the daemon's enforced list, then the platform's record), one at a time, and they live in the operations ledger:
// the tab opened again mid-write holds its buttons, and the accept link of an invite mail could not deliver is kept
// until whoever manages people moves on to the next write, since it can only be read there. The platform's record
// carries the tier and the rights, so a re-grade that moves either brings it along.

// What a write answers: the platform's roster, for an invite or a resend how it went out, and for access lowered or taken
// away what ended with it on the sandbox. The daemon's roster is not among them: it lands in the members cache entry as
// the daemon answers it.
interface RosterWrite {
    readonly members?: InviteRecord[];
    readonly ended?: AccessEnded | undefined;
    readonly delivery?: { readonly link: string; readonly delivery: InviteDelivery; readonly reason?: string };
}
// A refusal, and whether the roster on screen may no longer be true: the daemon granted, then the platform refused.
interface RosterRefusal {
    readonly notice: NoticeModel;
    readonly reload: boolean;
}
// The daemon's refusal, the first of the two writes: nothing changed, and it carries its own sentence, with what the
// daemon said as its cause.
class DaemonRefused extends Error {
    constructor(
        readonly sentence: string,
        options: ErrorOptions,
    ) {
        super(sentence, options);
    }
}
// What a roster write's refusal becomes, typed by the ledger's own option so the thrown value stays the ledger's to name.
type RosterFailed = Extract<RunOptions<RosterWrite, RosterRefusal>[`failed`], (...args: never[]) => RosterRefusal>;
const refusedAs =
    (recording: string): RosterFailed =>
    (error) =>
        error instanceof DaemonRefused
            ? { notice: noticeFrom(error.cause, error.sentence), reload: false }
            : { notice: noticeFrom(error, recording), reload: true };

// Not an error: already invited, just unreachable by mail; `sent` needs no entry here. Built when read, so the note
// follows a language switch.
const deliveryNote = (delivery: Exclude<InviteDelivery, "sent">): string =>
    ({
        unconfigured: t(`sandbox.sandboxAccess.deliveryUnconfigured`),
        "local-link": t(`sandbox.sandboxAccess.deliveryLocalLink`),
        refused: t(`sandbox.sandboxAccess.deliveryRefused`),
    })[delivery];

// What ended with somebody's access, and first the computers still let in that may be theirs, which only a person can tell.
const endedNote = (ended: AccessEnded | undefined): NoticeModel | undefined => {
    const { unnamed = [], computers = [], stopped = [] } = ended ?? {};
    const [title, ...rest] = [
        ...(unnamed.length === 0 ? [] : [t(`sandbox.sandboxAccess.endedUnnamed`, { names: unnamed.join(`, `) })]),
        ...(computers.length === 0 ? [] : [t(`sandbox.sandboxAccess.endedComputers`, { names: computers.join(`, `) })]),
        ...(stopped.length === 0 ? [] : [t(`sandbox.sandboxAccess.endedChats`, stopped.length)]),
    ];
    return title === undefined ? undefined : { tone: unnamed.length === 0 ? `info` : `warning`, title, ...(rest.length === 0 ? {} : { detail: rest.join(` `) }) };
};

// Whether the platform's record already holds these rights; absent is none on either side.
const sameRights = (recorded: readonly ManageRight[] | undefined, granted: readonly ManageRight[] | undefined): boolean => {
    const held = new Set(recorded ?? []);
    return held.size === (granted ?? []).length && (granted ?? []).every((right) => held.has(right));
};

// Daemon push first, enforced; sandboxRaw throws on non-2xx, so an unenforced grant is never recorded as sent. Its
// answer is the daemon's whole roster, which lands in the members cache entry (useMembers) whole.
const grantOnDaemon = async (grant: MemberGrant, refused: string): Promise<void> => {
    try {
        await grantMember(grant);
    } catch (err) {
        throw new DaemonRefused(refused, { cause: err });
    }
};

// A person's access written from their panel's draft, naming the revision of the row it stands on (revisionWrite.ts):
// refused as made from a row since replaced, it is moved onto the row as stored and written once more. The answer is
// the daemon's whole roster, the row as it now stands among it.
const accessOnDaemon = async (
    target: string,
    draft: AccessDraft,
    from: Standing<AccessDraft>,
    refused: string,
): Promise<Landed<AccessDraft> & { readonly ended: AccessEnded | undefined }> => {
    let went: AccessEnded | undefined;
    try {
        const landed = await writeOnRevision(draft, from, {
            conflict: MemberConflictSchema,
            draftOf: (row) => draftOf(row, row.tier),
            send: async (next, revision) => {
                const grant = draftGrant(target, next);
                const { members, ended: gone } = await grantMember(revision === undefined ? grant : { ...grant, revision });
                went = gone;
                const row = members.find((member) => member.email === target.toLowerCase());
                return { base: row === undefined ? next : draftOf(row, row.tier), revision: row?.revision };
            },
        });
        return { ...landed, ended: went };
    } catch (err) {
        throw new DaemonRefused(refused, { cause: err });
    }
};

export interface RosterWritesDeps {
    // The platform's invite records, which a write's answer replaces.
    readonly members: Ref<InviteRecord[]>;
    // Whether the daemon's roster cannot be trusted right now, and the notice that says so.
    readonly fencesUnknown: ComputedRef<boolean>;
    readonly grantsUnread: ComputedRef<NoticeModel | undefined>;
    // A person's access was taken away: their panel closes.
    readonly revoked: (email: string) => void;
}

type Writes = ReturnType<typeof useOperation<RosterWrite, RosterRefusal>>;

// The ledger key every roster write runs under, one at a time.
const ROSTER_WRITE = `access/members/write`;

/** The key one person's access saves under (workbench/autosave/autosave.ts), which their panel reads its Saved from. */
export const personWriteKey = (email: string): string => `access/members/${email}`;

// The ledger keeps one roster write going at a time and turns a second away (startOperation answers undefined): right for
// a press, whose button already says it is held, wrong for a save nobody pressed, which was dropped unheard while its
// panel said Saved. A save waits for the write ahead of it to end, then goes; one whose sandbox was switched meanwhile
// gives up rather than writing to the next one.
const ended = (key: string): Promise<void> => {
    if (!operationRunning(key)) {
        return Promise.resolve();
    }
    // A scope of its own: the wait can begin inside a closing panel's unmount, whose scope would end it with the panel.
    const scope = effectScope(true);
    return new Promise((resolve) => {
        scope.run(() =>
            watch(
                () => operationRunning(key),
                (running) => {
                    if (!running) {
                        scope.stop();
                        resolve();
                    }
                },
            ),
        );
    });
};
const inTurn = async <T>(start: () => Promise<T | undefined>): Promise<T | undefined> => {
    const same = sandboxScopeGuard();
    for (;;) {
        await ended(ROSTER_WRITE);
        if (!same()) {
            return undefined;
        }
        const outcome = await start();
        if (outcome !== undefined) {
            return outcome;
        }
    }
};

// What the tab says of its writes: a refusal, an invite whose link must be carried by hand, or what ended with an access.
const rosterNotices = (writes: Writes) => {
    // What the tab decided by itself (a roster it couldn't read, a re-grade it won't send), beside the writes' own words.
    const localNotice = ref<NoticeModel>();
    // The delivery an invite or resend reported, when mail did not carry it.
    const undelivered = computed(() => {
        const delivered = writes.operation.value?.state === `done` ? writes.value.value?.delivery : undefined;
        return delivered === undefined || delivered.delivery === `sent` ? undefined : delivered;
    });
    const deliveryNotice = computed((): NoticeModel | undefined => {
        const result = undelivered.value;
        return result === undefined || result.delivery === `sent`
            ? undefined
            : {
                  tone: `warning`,
                  title: deliveryNote(result.delivery),
                  detail: result.reason,
                  action: {
                      label: t(`ui.action.copyLink`),
                      // Uses the clicked element's own window; best-effort, so a refusal here isn't the invite failing.
                      // the link is printed whole beside the press, so a refused clipboard leaves it there to copy by hand.
                      run: () => void Promise.resolve(clipboardOf(document.activeElement)?.writeText(result.link)).catch(() => undefined),
                  },
              };
    });
    const endedNotice = computed(() => (writes.operation.value?.state === `done` ? endedNote(writes.value.value?.ended) : undefined));
    // The one thing the tab has to say right now: a failure, an invite whose link must be carried by hand, or what ended
    // with the access just lowered or taken away.
    const notice = computed(() => localNotice.value ?? writes.failure.value?.notice ?? deliveryNotice.value ?? endedNotice.value);
    return {
        localNotice,
        notice,
        // What the open panel says: a write it made that was refused, or a roster it cannot trust. A link to carry is the page's.
        panelNotice: computed(() => localNotice.value ?? writes.failure.value?.notice),
        // Accept link to carry when mail didn't; beside `notice`, not inside it, since a link is markup.
        handover: computed(() => (notice.value !== undefined && notice.value === deliveryNotice.value ? undelivered.value?.link : undefined)),
        // Clear the notice and its invite link together before the next write.
        clearNotice: (): void => {
            localNotice.value = undefined;
            writes.dismiss();
        },
    };
};

// The platform's records, read once and then kept by each write's own answer.
const rosterList = (writes: Writes, members: Ref<InviteRecord[]>, localNotice: Ref<NoticeModel | undefined>, sandboxId: () => string | undefined) => {
    // True until the first read lands; every later refresh rides a write's own response, never blank again.
    const listing = ref(true);
    const load = async (): Promise<void> => {
        const id = sandboxId();
        if (id === undefined) {
            listing.value = false;
            return;
        }
        // Only this tab's own words: an invite's link kept in the ledger outlives the tab being opened again.
        localNotice.value = undefined;
        // A first read, or one asked for once the reader turns out to manage people, draws the wait rather than nobody.
        if (members.value.length === 0) {
            listing.value = true;
        }
        try {
            // The platform's records only: the daemon's roster, the one that says which cards a guest holds, is its own
            // cache entry. One that isn't answering leaves the list up and says the fences are unknown (`grantsUnread`),
            // rather than drawing every row as unfenced.
            members.value = (await apiClient.invite.list({ sandboxId: id })).members;
        } catch (err) {
            localNotice.value = noticeFrom(err, t(`sandbox.sandboxAccess.couldntLoadAccessList`));
        } finally {
            listing.value = false;
        }
    };
    // A write's answer is the platform's roster as it now stands, put on screen by whichever mount of the tab is up when
    // it lands; a write refused after the daemon granted leaves the screen unsure, so the platform's roster is read again
    // (the daemon's is already the cache's).
    watch(
        () => writes.operation.value,
        (now, before) => {
            if (before?.state !== `running` || now === undefined || now.order !== before.order || now.state === `running`) {
                return;
            }
            if (now.state === `failed`) {
                if (now.failure?.reload === true) {
                    void load();
                }
                return;
            }
            if (now.value?.members !== undefined) {
                members.value = now.value.members;
            }
        },
    );
    return { listing, load };
};

// What every write reads: the ledger, the sandbox it writes to, and how the tab stands.
interface WriteContext extends RosterWritesDeps {
    readonly writes: Writes;
    readonly sandboxId: () => string | undefined;
    readonly talksTo: ReturnType<typeof useRoleReach>[`talksTo`];
    readonly localNotice: Ref<NoticeModel | undefined>;
    readonly clearNotice: () => void;
}

// Sending someone in: the grant to the daemon, then the platform's record and its mail.
const inviteWrites = ({ writes, sandboxId, talksTo, clearNotice }: WriteContext) => ({
    invite: async (value: string, draft: AccessDraft): Promise<boolean> => {
        const id = sandboxId();
        if (id === undefined || writes.busy.value || draftProblem(draft, talksTo(draft)) !== undefined) {
            return false;
        }
        clearNotice();
        const grant = draftGrant(value, draft);
        const outcome = await writes.run({
            what: t(`sandbox.sandboxAccess.invitingWhom`, { email: value }),
            failed: refusedAs(t(`sandbox.sandboxAccess.recordingInviteFailed`)),
            // The link mail could not carry is read here or nowhere.
            keep: true,
            task: async () => {
                await grantOnDaemon(grant, t(`sandbox.sandboxAccess.couldntGrantAccess`));
                const result = await apiClient.invite.create({ sandboxId: id, email: value, tier: grant.tier, manages: grant.manages });
                return { members: result.members, delivery: result };
            },
        });
        return outcome?.state === `done`;
    },
    resend: async (target: string): Promise<boolean> => {
        const id = sandboxId();
        if (id === undefined || writes.busy.value) {
            return false;
        }
        clearNotice();
        const outcome = await writes.run({
            what: t(`sandbox.sandboxAccess.invitingWhom`, { email: target }),
            // Nothing was granted first, so a refusal leaves the roster as it is.
            failed: (error) => ({ notice: noticeFrom(error, t(`sandbox.sandboxAccess.couldntResendInvite`)), reload: false }),
            keep: true,
            task: async () => {
                const result = await apiClient.invite.resend({ sandboxId: id, email: target });
                return { members: result.members, delivery: result };
            },
        });
        // Sent: a link the mail could not carry is said above the tiles, with the panel left open.
        return outcome?.state === `done`;
    },
});

// Changes what a person holds with the same two-write, daemon-first order as an invite: the whole grant to the daemon,
// then the tier and rights to the platform's record when either moved. Applies on the person's next request. The grant
// names the revision of the row the draft stands on, read from `held` when its turn comes; what it changed that was
// changed elsewhere too goes to `clashed`.
const saveWrite =
    ({ writes, sandboxId, talksTo, clearNotice, members, fencesUnknown, grantsUnread, localNotice }: WriteContext) =>
    async (target: string, draft: AccessDraft, held: Held<AccessDraft>, clashed: ClashNote): Promise<boolean> => {
        const id = sandboxId();
        if (id === undefined || draftProblem(draft, talksTo(draft)) !== undefined) {
            return false;
        }
        clearNotice();
        if (fencesUnknown.value) {
            localNotice.value = grantsUnread.value;
            return false;
        }
        const outcome = await inTurn(() =>
            writes.run({
                what: t(`sandbox.sandboxAccess.changingAccessOf`, { email: target }),
                failed: refusedAs(t(`sandbox.sandboxAccess.recordingRoleFailed`)),
                // Quiet: the panel's own Saved is the answer.
                quiet: true,
                task: async () => {
                    // Read when its turn comes: the write it waited behind may have moved the record, and the row.
                    const recorded = members.value.find((member) => member.email === target);
                    // Same split as the invite: only the first of the two writes can be a sandbox that isn't answering.
                    const landed = await accessOnDaemon(target, draft, held.standing, t(`sandbox.sandboxAccess.couldntChangeRole`));
                    clashed(landed.clashed);
                    const grant = draftGrant(target, landed.written);
                    if (recorded?.tier === grant.tier && sameRights(recorded.manages, grant.manages)) {
                        return { ended: landed.ended };
                    }
                    const result = await apiClient.invite.setTier({ sandboxId: id, email: target, tier: grant.tier, manages: grant.manages });
                    return { members: result.members, ended: landed.ended };
                },
            }),
        );
        return outcome?.state === `done`;
    };

// Taking access away: the daemon first, so a sandbox that refuses or is offline leaves nothing standing on record alone.
const revokeWrite =
    ({ writes, sandboxId, clearNotice, revoked }: WriteContext) =>
    async (target: string): Promise<void> => {
        const id = sandboxId();
        if (id === undefined || writes.busy.value) {
            return;
        }
        // A change to their access still waiting would grant them again once this has taken it away.
        forgetAutosave(personWriteKey(target));
        clearNotice();
        // Quiet: the row going away is the answer, and what ended with it is said where the row was.
        const outcome = await writes.run({
            what: t(`sandbox.sandboxAccess.revokingWhom`, { email: target }),
            failed: refusedAs(t(`sandbox.sandboxAccess.clearingRecordFailed`)),
            quiet: true,
            task: async () => {
                let went: AccessEnded | undefined;
                try {
                    went = (await revokeMember(target)).ended;
                } catch (err) {
                    throw new DaemonRefused(t(`sandbox.sandboxAccess.couldntRevokeAccess`), { cause: err });
                }
                const result = await apiClient.invite.revoke({ sandboxId: id, email: target });
                return { members: result.members, ended: went };
            },
        });
        if (outcome?.state === `done`) {
            revoked(target);
        }
    };

// Debounced, since several flips or a few ticks are one intent, not one write each.
const PERSON_SAVE_DELAY_MS = 600;

export function useRosterWrites(deps: RosterWritesDeps) {
    const sandbox = useSandbox();
    const sandboxId = (): string | undefined => sandbox.activeSandboxId.value;
    // Which assistants a fence hands over: derived from where each card works, never picked per person.
    const { talksTo } = useRoleReach();
    const writes = useOperation<RosterWrite, RosterRefusal>(ROSTER_WRITE);
    const notices = rosterNotices(writes);
    const context: WriteContext = { ...deps, writes, sandboxId, talksTo, localNotice: notices.localNotice, clearNotice: notices.clearNotice };
    const saveAccess = saveWrite(context);

    // The panel hands on each change as it is made. The wait that makes a run of clicks one write is the app's, per
    // person (workbench/autosave/autosave.ts), so it outlives the panel and this tab alike: a change made while that person's
    // write is on its way waits behind it, only the newest is sent, and what it came to is what their panel says. A
    // write is one at a time across the roster too (`inTurn`), so a save behind an invite waits for it rather than being
    // turned away.
    // The draft stands on `held`, the panel's: the row it was read from and that row's revision, which the write names.
    const savePerson = (target: string, draft: AccessDraft, held: Held<AccessDraft>): void => {
        autosave(
            personWriteKey(target),
            draft,
            async (next, clashed) => {
                // What refused it is said on the panel already (the ledger's failure, or the tab's own notice); the
                // record has only to hold that it did not land.
                if (!(await saveAccess(target, next, held, clashed))) {
                    throw new Error(`access of ${target} not saved`);
                }
            },
            PERSON_SAVE_DELAY_MS,
        );
    };

    return {
        busy: writes.busy,
        ...notices,
        ...rosterList(writes, deps.members, notices.localNotice, sandboxId),
        ...inviteWrites(context),
        savePerson,
        revoke: revokeWrite(context),
    };
}
