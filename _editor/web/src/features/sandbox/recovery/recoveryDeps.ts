import { DaemonHealthReadingSchema } from "@intentic/sandbox-contract/schemas/system";
import { RelinkAnswerSchema, type RelinkAnswer, type RelinkRequest } from "@intentic/sandbox-contract/schemas/platform-link";
import { z } from "zod";
import { apiClient } from "../../../lib/useApi";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import type { SandboxTarget } from "../../../client/sandbox/sandboxTarget";
import { useSandboxSession } from "../../../client/session/sandboxSession";
import { fetchAs, type SandboxBearer } from "../../../client/session/sessionCall";
import { forgetSandbox, missingSandboxes, type RememberedSandbox } from "../../../client/directory/deviceDirectory";
import { sandboxAt } from "./directMode";
import type { RecoveryDeps } from "./useRecovery";
import { t } from "@intentic/ui/i18n";

// The recovery screen's dependencies against the real world: the daemon's own doors for the sandbox (/health, POST
// /platform/relink, both straight from this browser), the platform's for the account (lookup, adoption ticket).

// Long enough for a tunnel's first answer; a sandbox that takes longer reads as not answering, and the reader checks again.
const HEALTH_BUDGET_MS = 10_000;
// A Reconnect waits on the daemon waiting on the platform twice (adopt, then announce), each bounded by a quiet minute
// on the daemon's side; this only stops a dead tunnel from holding the button forever.
const RELINK_BUDGET_MS = 150_000;

const RefusalSchema = z.object({ error: z.string() });

const health = async (daemonUrl: string): Promise<{ readonly sandboxId: string | undefined } | undefined> => {
    try {
        const response = await fetch(`${daemonUrl}/health`, { cache: `no-store`, signal: AbortSignal.timeout(HEALTH_BUDGET_MS) });
        if (!response.ok) {
            return undefined;
        }
        // The contract's loose reading of a daemon's health: a daemon of any age answers it.
        const parsed = DaemonHealthReadingSchema.safeParse(await response.json());
        return { sandboxId: parsed.success ? parsed.data.sandboxId : undefined };
    } catch {
        // allow(silent-catch): DNS, TLS, CORS and a dead tunnel all mean the same thing here: nothing answers.
        return undefined;
    }
};

// Keyed by the row id the platform last listed it under, which is what this browser keeps its session and key by.
const targetOf = (entry: RememberedSandbox): SandboxTarget => ({ sandboxId: entry.id, base: entry.daemonUrl, connectToken: undefined });

const relink = async (entry: RememberedSandbox, bearer: SandboxBearer, request: RelinkRequest): Promise<RelinkAnswer> => {
    // allow(contract-paths): a sandbox no list holds, reached with the session just minted there; sandboxRaw calls the one on screen
    const response = await fetchAs(targetOf(entry), bearer, `/platform/relink`, {
        method: `POST`,
        headers: { "content-type": `application/json` },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(RELINK_BUDGET_MS),
    });
    // allow(silent-catch): a body that is not JSON is a refusal without a reason, named by its status below.
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
        const refusal = RefusalSchema.safeParse(body);
        throw new Error(refusal.success ? refusal.data.error : t(`sandbox.recoveryDeps.sandboxAnswered`, { status: response.status }));
    }
    return RelinkAnswerSchema.parse(body);
};

// For one account, and the address an /open link named when there was one (it joins the candidates if it is not one).
export const liveRecoveryDeps = (email: string, url: string | undefined): RecoveryDeps => {
    const { getSessionToken } = useSandboxSession();
    const { create, attach, refresh } = useSandbox();
    return {
        candidates: () => {
            const missing = missingSandboxes(email);
            return url === undefined || missing.some((entry) => entry.daemonUrl === url) ? missing : [...missing, sandboxAt(url)];
        },
        health,
        lookup: async (sandboxIds) => (await apiClient.sandbox.lookup({ sandboxIds: [...sandboxIds] })).sandboxes,
        ticket: (sandboxId) => apiClient.sandbox.adoptionTicket({ sandboxId }),
        // Keyed by the row id the platform last listed it under, so a session this browser still holds is spent first.
        bearer: (entry) => getSessionToken(targetOf(entry)),
        relink,
        attach: async (entry) => {
            const row = await create(entry.name);
            await attach(row.id, entry.daemonUrl);
        },
        refreshList: () => refresh(),
        forget: (entry) => forgetSandbox(email, entry.daemonUrl),
    };
};
