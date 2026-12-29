import { PlatformIdentitySchema, type SandboxSummary } from "@intentic/api-contract";
import { hashKey } from "@tanstack/vue-query";
import { watch } from "vue";
import { environment } from "../../../app/environments/environment";
import { queryClient } from "../../../lib/queryPersistence";
import { apiClient } from "../../../lib/useApi";
import { useAuth } from "../../../client/auth/useAuth";
import { SANDBOX_LIST_KEY } from "../../../client/sandbox/useSandbox";
import { sandboxIdOfDaemonUrl } from "@intentic/sandbox-contract/ids/hostnames";
import { forgetSandbox, type LocalIds, missingSandboxes, noteUnknown, rememberListed } from "../../../client/directory/deviceDirectory";
import { addressingOf } from "../../../client/endpoint/addressingOf";
import { loopbackIdOf } from "../../../client/endpoint/endpoint";
import { rememberedLogoOf } from "../../../client/directory/logoThumbnail";
import { directMode } from "../../../client/directory/directState";

// Keeps the device's memory (deviceDirectory.ts) up with every list the platform answers, and asks the platform about
// any remembered sandbox a list lacks: deleted or someone else's is let go of here, unknown is marked, and only that is
// offered back. Without the question, a sandbox deleted on a phone would come back on the laptop as "lost".

// Which database the platform reads, asked once per page load (GET /api/identity): a different one than remembered is
// how a reset tells itself apart from an account that simply has nothing listed. Undefined when it cannot say. One
// platform answers one page load, so the first answer is kept for it.
let identity: Promise<string | undefined> | undefined;

const askIdentity = async (): Promise<string | undefined> => {
    try {
        const response = await fetch(`${environment.api.url}/api/identity`, { signal: AbortSignal.timeout(5000) });
        const parsed = response.ok ? PlatformIdentitySchema.safeParse(await response.json()) : undefined;
        return parsed?.success === true ? parsed.data.identity : undefined;
    } catch {
        // a platform that cannot say which database it reads is remembered without one.
        return undefined;
    }
};

const platformIdentity = (): Promise<string | undefined> => {
    identity ??= askIdentity();
    return identity;
};

// The loopback id of each own-machine row the reader owns, read off its connect token (or the address it was connected
// by), so the device can remember where the sandbox answers on its own computer without keeping the token
// (deviceDirectory.ts `localId`). A member's row has no token, and a machine we run is never this computer.
export const localIdsOf = async (rows: readonly SandboxSummary[]): Promise<LocalIds> => {
    const read = await Promise.all(
        rows.map(async (row) =>
            row.token === null || row.token === `` || row.hosted !== null || row.daemonUrl === null
                ? undefined
                : ([row.id, await loopbackIdOf(addressingOf(row, row.daemonUrl))] as const),
        ),
    );
    return new Map(read.filter((pair): pair is readonly [string, string] => pair?.[1] !== undefined && pair[1] !== ``));
};

// What the platform holds of the missing sandboxes it has not been asked about yet; one question per list, never a
// failure (asked again after the next one).
const askAboutMissing = async (email: string): Promise<void> => {
    const asked = missingSandboxes(email).flatMap((entry) => {
        const sandboxId = entry.standing === undefined ? sandboxIdOfDaemonUrl(entry.daemonUrl) : undefined;
        return sandboxId === undefined ? [] : [{ sandboxId, entry }];
    });
    if (asked.length === 0) {
        return;
    }
    // an unanswered lookup forgets nothing and is asked again with the next list; see the comment above.
    const answer = await apiClient.sandbox.lookup({ sandboxIds: asked.map((each) => each.sandboxId) }).catch(() => undefined);
    for (const { sandboxId, entry } of asked) {
        const standing = answer?.sandboxes.find((held) => held.sandboxId === sandboxId)?.standing;
        if (standing === `deleted` || standing === `other`) {
            forgetSandbox(email, entry.daemonUrl);
        } else if (standing === `unknown`) {
            noteUnknown(email, entry.daemonUrl);
        }
    }
};

// A runner of every window's (shell/editorRunners.ts), like the notification sources: every list the platform answers is remembered
// for the account that asked, never one this window seeded itself while open directly.
export const startRememberingSandboxes = (): void => {
    const listHash = hashKey(SANDBOX_LIST_KEY);
    queryClient.getQueryCache().subscribe((event) => {
        if (event.type !== `updated` || event.action.type !== `success` || event.query.queryHash !== listHash) {
            return;
        }
        const account = useAuth().user.value;
        if (account === null || directMode.value) {
            return;
        }
        const rows = queryClient.getQueryData<SandboxSummary[]>(SANDBOX_LIST_KEY) ?? [];
        // Each logo as a thumbnail (client/directory/logoThumbnail.ts): the memory must fit where it is kept.
        const thumbnailed = Promise.all(rows.map(async (row) => ({ ...row, image: await rememberedLogoOf(row.image) })));
        void Promise.all([platformIdentity(), localIdsOf(rows), thumbnailed]).then(async ([held, localIds, remembered]) => {
            rememberListed(account, remembered, held, new Date(), localIds);
            await askAboutMissing(account.email);
        });
    });
    // Back on the platform after an outage spent open directly: the list it answers replaces the one remembered.
    watch(directMode, (now, was) => {
        if (was && !now) {
            void queryClient.invalidateQueries({ queryKey: SANDBOX_LIST_KEY });
        }
    });
};
