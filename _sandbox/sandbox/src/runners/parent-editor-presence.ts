import type { RunnerEditorPresence } from "@intentic/sandbox-contract/protocol/doors/runner-approvals";
import type { Services } from "../composition.js";
import { randomBytes } from "node:crypto";
import { editorQuietMs, editorVisits, peopleAtEditor } from "../system/presence.js";
import { opt } from "../opt.js";

/* THE PARENT'S EDITOR IS THE PRESENCE AUTHORITY FOR ITS RUNNERS. A runner normally has no editor connected at all; reading
   its local roster made every owner look away and let plans and questions answer themselves. The parent pushes a snapshot
   on every runner connect and on every local presence change. The runner keeps only the newest one and ages its quiet
   duration locally, so the two machines' clocks never have to agree. Before the first snapshot, away answers fail closed. */

export interface ParentEditorPresence {
    readonly current: () => RunnerEditorPresence | undefined;
    readonly update: (presence: RunnerEditorPresence) => void;
    readonly visits: (listener: () => void) => () => void;
}

export const createParentEditorPresence = (): ParentEditorPresence => {
    let current: RunnerEditorPresence | undefined;
    let reportedAt = Number.NEGATIVE_INFINITY;
    const listeners = new Set<() => void>();
    return {
        current: () => current,
        update: (presence) => {
            if (presence.epoch !== undefined && presence.sequence !== undefined) {
                if (current?.epoch === presence.epoch && (current.sequence ?? -1) >= presence.sequence) {
                    return;
                }
                // Only a connection snapshot may replace another boot's epoch; a delayed report from the old boot cannot.
                if (current?.epoch !== undefined && current.epoch !== presence.epoch && presence.reset !== true) {
                    return;
                }
            } else if (reportedAt > presence.at) {
                // Compatibility with a parent from before sequence numbers. New parents never depend on their wall clock.
                return;
            }
            reportedAt = presence.at;
            current = { ...presence, at: Date.now() };
            for (const listener of listeners) {
                listener();
            }
        },
        visits: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
};

/** The parent's pushing half; answers its stop, which tests use. Socket failures are ordinary and the next connect resends. */
export const shareParentEditorPresence = ({ runnerHub }: Pick<Services, "runnerHub">): (() => void) => {
    const epoch = randomBytes(8).toString("hex");
    let sequence = 0;
    const report = (reset?: true): RunnerEditorPresence => ({
        people: peopleAtEditor(),
        quietMs: editorQuietMs(),
        at: Date.now(),
        epoch,
        sequence: sequence++,
        ...opt("reset", reset),
    });
    const push = (id: string, reset?: true): void => {
        void runnerHub
            .client(id)
            ?.editorPresence(report(reset))
            // A runner from before this door, or one whose socket just went, gets the next snapshot on reconnect.
            .catch(() => undefined);
    };
    const unwatch = runnerHub.watch((event) => {
        if (event.kind === "connected") {
            push(event.id, true);
        }
    });
    const unvisits = editorVisits(() => {
        for (const id of runnerHub.connected()) {
            push(id);
        }
    });
    for (const id of runnerHub.connected()) {
        push(id, true);
    }
    return () => {
        unwatch();
        unvisits();
    };
};

export interface AwayEditorPresence {
    readonly atEditor: () => readonly string[];
    readonly quietMs: () => number;
}

// Read runner mode per call: enrollment happens after composition. An enrolled runner with no report yet is not away.
export const awayEditorPresence = (services: Partial<Pick<Services, "runnerParent" | "parentPresence">>): AwayEditorPresence => ({
    atEditor: () => {
        if (services.runnerParent?.current === undefined || services.parentPresence === undefined) {
            return peopleAtEditor();
        }
        return services.parentPresence.current()?.people ?? ["parent presence not reported yet"];
    },
    quietMs: () => {
        if (services.runnerParent?.current === undefined || services.parentPresence === undefined) {
            return editorQuietMs();
        }
        const current = services.parentPresence.current();
        return current === undefined ? 0 : current.quietMs + Math.max(0, Date.now() - current.at);
    },
});
