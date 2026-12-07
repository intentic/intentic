import { type FSWatcher, watch } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { AuditEvent, AuditStatus } from "@intentic/sandbox-contract/schemas/audit";
import { type AuditSettings, AuditSettingsSchema } from "@intentic/sandbox-contract/schemas/data-protection";
import type { Logger } from "pino";
import type { SecretsSlice } from "../secrets/secrets-slice.js";
import type { SandboxSettingsStore } from "../settings/settings-store.js";
import { defineDocument } from "../store/evolution/documents.js";
import type { JsonFile } from "../store/json-file.js";
import { openDocument } from "../store/open-document.js";
import { AUDIT_INBOX_DIR, drainAuditInbox } from "../auth/host/host-session.js";
import { createAuditForwarder } from "./audit-forward.js";
import { type AuditLog, fileAuditLog, segmentPrunableAt } from "./audit-store.js";
import { settingsDiff } from "./settings-diff.js";

// services.audit: the one door every module records through, and what the /audit routes read. `record` is the whole of
// what another module needs:
//
//     services.audit.record({ actor, action: "retention.swept", target: "transcripts", details: { deleted: 12 } });
//
// It returns at once and never throws; the write, the chain and the forward happen behind it. `actor` is
// `actorOfCaller(identity, principal)` for a request (audit-actor.ts), `{ kind: "agent", conversationId }` for an agent's
// own act, `{ kind: "system", reason }` for the sandbox's. Keep `details` to a few facts, never a secret's value.

// setTimeout's ceiling: a prune further out wakes early once and waits out the rest.
const LONGEST_TIMER_MS = 2_147_483_647;

// The audit settings the trail last saw in force, kept beside it: settings.json lives in the workspace, where an agent or
// a hand edit can change it without passing a route, so the check each change of it runs compares and records what
// changed that way.
export const auditSettingsSeenDocument = defineDocument({
    root: "history",
    path: "audit/settings-seen.json",
    portability: "carry",
    schema: AuditSettingsSchema,
});

export interface AuditService {
    readonly record: (event: AuditEvent) => void;
    // The settings page saved these audit settings itself, and the route's own record says so: the tick need not.
    readonly adoptSettings: (settings: AuditSettings) => Promise<void>;
    // Whether reads are recorded now; read per request, cached for a tick.
    readonly recordsReads: () => boolean;
    readonly log: AuditLog;
    readonly status: () => Promise<AuditStatus>;
    // Prunes, notices outside changes to the audit settings, takes the inbox's notes and starts forwarding; then again on
    // each moment that may need it, never on a beat: a save or hand edit of settings.json (`settingsChanged`), a note
    // landing in the inbox (watched), and the instant the oldest month passes its retention.
    readonly start: (settingsChanged?: (listener: () => void) => () => void) => void;
    readonly stop: () => void;
    // One check, for a test or the boot step: what start() runs on each of those.
    readonly tick: () => Promise<void>;
}

export interface AuditServiceDeps {
    readonly historyRoot: string;
    readonly settings: () => Promise<AuditSettings>;
    readonly secretValue: (name: string) => Promise<string | undefined>;
    readonly warn: (message: string, error?: Error) => void;
    readonly fetch?: typeof fetch;
}

// Records a change to the audit settings that reached settings.json without a route (an agent's or a hand edit).
const noticeOutsideChange = async (seen: Pick<JsonFile<AuditSettings | undefined>, "read" | "update">, log: AuditLog, current: AuditSettings): Promise<void> => {
    const before = await seen.read();
    if (before === undefined) {
        await seen.update(() => current);
        return;
    }
    const changed = settingsDiff({ audit: before }, { audit: current });
    if (changed.length === 0) {
        return;
    }
    await seen.update(() => current);
    log.record({
        actor: { kind: "system", reason: "settings file" },
        action: "audit.settings.changed_outside",
        target: "settings.audit",
        details: { changed },
    });
};

// One wall-clock deadline (a retention prune, weeks out): armed at an instant, or disarmed with undefined. Past
// setTimeout's ceiling it wakes early once and waits out the rest.
const deadline = (fire: () => void) => {
    let timer: NodeJS.Timeout | undefined;
    const at = (instant: number | undefined): void => {
        clearTimeout(timer);
        timer = undefined;
        if (instant === undefined) {
            return;
        }
        timer = setTimeout(() => {
            timer = undefined;
            if (Date.now() < instant) {
                at(instant);
            } else {
                fire();
            }
        }, Math.min(LONGEST_TIMER_MS, Math.max(0, instant - Date.now())));
        timer.unref();
    };
    return { at, armed: (): boolean => timer !== undefined };
};

// Tells `changed` each time a note lands in the audit inbox (written by a process inside the container, which only this
// one may append for: auth/host/host-session.ts). Made first if missing, as the writer makes it; told once the watch
// stands, for a note that landed before it. Answers the stop.
const watchInbox = (historyRoot: string, changed: () => void, warn: AuditServiceDeps["warn"]): (() => void) => {
    const dir = join(historyRoot, AUDIT_INBOX_DIR);
    let watcher: FSWatcher | undefined;
    let stopped = false;
    void mkdir(dir, { recursive: true, mode: 0o700 })
        .then(() => {
            if (stopped) {
                return;
            }
            watcher = watch(dir, { persistent: false }, changed);
            watcher.on("error", (error) => warn("audit: the inbox watch broke; its notes are taken at the next check", error));
            changed();
        })
        .catch((error: Error) => warn("audit: the inbox could not be watched; its notes are taken at the next check", error));
    return () => {
        stopped = true;
        watcher?.close();
    };
};

export const createAuditService = (deps: AuditServiceDeps): AuditService => {
    const log = fileAuditLog(deps.historyRoot, (message, error) => deps.warn(message, error));
    const forwarder = createAuditForwarder({ ...deps, log, warn: (message) => deps.warn(message) });
    log.onAppend(() => {
        forwarder.kick();
        // The first month file is the first thing a prune is ever due for.
        if (started && !pruneDue.armed()) {
            void armPrune().catch((error: Error) => deps.warn("audit: the next retention prune could not be armed", error));
        }
    });
    const seen = openDocument<typeof auditSettingsSeenDocument, AuditSettings | undefined>(
        auditSettingsSeenDocument,
        join(deps.historyRoot, auditSettingsSeenDocument.path),
        { fallback: () => undefined, read: (value) => value },
    );
    let reads = false;
    let started = false;
    let stops: (() => void)[] = [];

    const tick = async (): Promise<void> => {
        const current = await deps.settings();
        reads = current.recordReads;
        await noticeOutsideChange(seen, log, current);
        // What a verb run inside the container wrote for the trail, which only this process may append to (a sign-in
        // the machine minted: auth/host/host-session.ts).
        await drainAuditInbox(deps.historyRoot, log.record, deps.warn);
        const deleted = await log.prune(current.retentionDays);
        if (deleted.length > 0) {
            log.record({
                actor: { kind: "system", reason: "retention" },
                action: "audit.pruned",
                details: { segments: deleted, retentionDays: current.retentionDays },
            });
        }
        await armPrune(current.retentionDays);
        forwarder.kick();
    };

    // One check at a time, in order: two changes never race the seen-settings document or the inbox.
    let checking = Promise.resolve();
    const check = (): void => {
        checking = checking.then(tick).catch((error: Error) => deps.warn("audit: the check failed", error));
    };
    // Armed at the instant the oldest month file falls past its retention, by every check and every first file.
    const pruneDue = deadline(check);
    async function armPrune(days?: number): Promise<void> {
        const [oldest] = await log.segments();
        pruneDue.at(!started || oldest === undefined ? undefined : segmentPrunableAt(oldest, days ?? (await deps.settings()).retentionDays));
    }

    return {
        record: log.record,
        adoptSettings: async (settings) => {
            reads = settings.recordReads;
            await seen.update(() => settings);
            forwarder.kick();
        },
        recordsReads: () => reads,
        log,
        status: async () => {
            const [forwarding, oldestAt, segments] = await Promise.all([forwarder.status(), log.oldestAt(), log.segments()]);
            const status: AuditStatus = { segments };
            if (forwarding !== undefined) {
                status.forwarding = forwarding;
            }
            if (oldestAt !== undefined) {
                status.oldestAt = oldestAt;
            }
            return status;
        },
        start: (settingsChanged) => {
            if (started) {
                return;
            }
            started = true;
            stops = [settingsChanged?.(check) ?? (() => undefined), watchInbox(deps.historyRoot, check, deps.warn)];
            check();
        },
        stop: () => {
            started = false;
            for (const stop of stops) {
                stop();
            }
            stops = [];
            pruneDue.at(undefined);
            forwarder.stop();
        },
        tick,
    };
};

// The service as the daemon composes it: its settings from settings.json, the forward token from the stored secrets
// (read through `secrets` per send, since the secrets are composed beside it).
export const auditServiceOf = (
    historyRoot: string,
    settings: Pick<SandboxSettingsStore, "get">,
    secrets: () => Pick<SecretsSlice, "secretRegistry">,
    logger: Pick<Logger, "warn">,
): AuditService =>
    createAuditService({
        historyRoot,
        settings: async () => (await settings.get()).audit,
        secretValue: async (name) => (await secrets().secretRegistry()).find((secret) => secret.name === name)?.value,
        warn: (message, error) => logger.warn(error === undefined ? {} : { err: error }, message),
    });
