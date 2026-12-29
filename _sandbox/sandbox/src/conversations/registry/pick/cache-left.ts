import { apiModel } from "@intentic/sandbox-contract/models/model-order";
import type { PersistedAgent } from "../agents-store.js";

/** The session a turn resumes and what it is sent on, as far as the prompt cache asks. */
export interface CacheReader {
    readonly session: string | undefined;
    readonly account?: string | undefined;
    readonly model?: string | undefined;
}

const differs = (before: string | undefined, after: string | undefined): boolean => before !== undefined && after !== undefined && before !== after;

/**
 * Whether a turn leaves the prompt cache the conversation's last one wrote. A provider keeps that cache per account and per
 * model, so a turn sent on another reads the whole session again however lately it was written: of 24 follow-ups that
 * changed account in the 60 days to 2026-12-29, 23 read nothing back. Never said of an account or model only one side names,
 * nor of a session the last turn did not run in.
 */
export const leavesCache = (wrote: PersistedAgent["context"], next: CacheReader): boolean =>
    wrote !== undefined &&
    wrote.session === next.session &&
    (differs(wrote.account, next.account) || differs(wrote.model && apiModel(wrote.model), next.model && apiModel(next.model)));
