import type { Alert, Item, RepoState } from "../wire.js";
import type { State } from "./state.js";

/* GITHUB'S SECURITY ALERTS, A BATCH AN AGENT (2026-12-22). A malware alert is rare and urgent, so it is handed over the
   round it is read. Code scanning alerts are many and slow: once a day a repository's new ones go to one agent together,
   the worst first, at most twenty. Each batch is an item of the board like any other, so what the shared rule gives an
   issue holds here (auto.ts): one agent, started once, never again on the same alerts.

   Why by the day. On intentic/intentic, 1032 code scanning alerts in 137 days, replayed: an agent an alert is 903
   agents, one a push 315, one a day 118. An agent's opening, its checks and its review cost the same for one alert as for
   ten. Past about twenty the conversation carries every earlier alert through each call, and costs more again.

   Why no quicker lane for a critical one. Of 42 critical alerts there, 36 were dismissed as not real and one was fixed.

   Rejected: waiting for the last batch to be settled before cutting the next, since one alert nobody dismisses would
   then hold back every later one, in silence. */

type AlertKind = Alert[`kind`];
type Batches = State[`batches`];

export const ALERT_POLICY: Readonly<Record<AlertKind, { readonly everyMs: number; readonly atMost: number }>> = {
    malware: { everyMs: 0, atMost: Number.POSITIVE_INFINITY },
    "code-scanning": { everyMs: 24 * 60 * 60_000, atMost: 20 },
};
const KINDS: readonly AlertKind[] = [`malware`, `code-scanning`];

// Worst first; within a severity a rule's alerts sit together, since they are usually settled the same way.
const SEVERITIES: readonly Alert[`severity`][] = [`critical`, `high`, `medium`, `low`];
const worstFirst = (left: Alert, right: Alert): number =>
    SEVERITIES.indexOf(left.severity) - SEVERITIES.indexOf(right.severity) ||
    left.rule.localeCompare(right.rule) ||
    (left.path ?? ``).localeCompare(right.path ?? ``) ||
    left.number - right.number;

/** The batches after a read of `repo`'s open alerts: alerts in no batch yet are cut into one when their kind is due, and
 *  a batch with nothing left open is forgotten once it no longer holds back the next. */
export const batched = (batches: Batches, repo: string, open: readonly Alert[], now: number): Batches => {
    const next: Batches = Object.fromEntries(Object.entries(batches).filter(([, batch]) => batch.repo !== repo));
    for (const kind of KINDS) {
        const { everyMs, atMost } = ALERT_POLICY[kind];
        const ofKind = open.filter((alert) => alert.kind === kind);
        const openNumbers = new Set(ofKind.map((alert) => alert.number));
        const kept = Object.entries(batches).filter(
            ([, batch]) => batch.repo === repo && batch.kind === kind && (now - batch.at < everyMs || batch.alerts.some((number) => openNumbers.has(number))),
        );
        Object.assign(next, Object.fromEntries(kept));
        const taken = new Set(kept.flatMap(([, batch]) => batch.alerts));
        const waiting = ofKind.filter((alert) => !taken.has(alert.number));
        const due = kept.every(([, batch]) => now - batch.at >= everyMs);
        if (waiting.length > 0 && due) {
            const alerts = waiting
                .toSorted(worstFirst)
                .slice(0, atMost)
                .map((alert) => alert.number);
            next[`${repo}:${kind}:${Math.max(...alerts)}`] = { repo, kind, at: now, alerts };
        }
    }
    return next;
};

// What a batch is about, by rule (for malware, by package), the most frequent first: `js/file-system-race ×3, js/bad-tag-filter +2`.
const RULES_NAMED = 3;
const rulesOf = (alerts: readonly Alert[]): string => {
    const counts = new Map<string, number>();
    for (const alert of alerts) {
        counts.set(alert.rule, (counts.get(alert.rule) ?? 0) + 1);
    }
    const rules = [...counts].toSorted((left, right) => right[1] - left[1]);
    const named = rules.slice(0, RULES_NAMED).map(([rule, count]) => (count === 1 ? rule : `${rule} ×${count}`));
    return `${named.join(`, `)}${rules.length > RULES_NAMED ? ` +${rules.length - RULES_NAMED}` : ``}`;
};

/** Each batch of `repo` with an alert still open, as an item: its open alerts, and the agent press as its only one. */
export const batchItems = (batches: Batches, repo: RepoState, open: readonly Alert[]): Item[] =>
    Object.entries(batches).flatMap(([id, batch]): Item[] => {
        const alerts = batch.repo === repo.repo ? open.filter((alert) => alert.kind === batch.kind && batch.alerts.includes(alert.number)).toSorted(worstFirst) : [];
        if (alerts.length === 0) {
            return [];
        }
        return [
            {
                id,
                repo: repo.repo,
                host: repo.host,
                project: repo.project,
                kind: batch.kind,
                number: Math.max(...batch.alerts),
                title: rulesOf(alerts),
                // GitHub's page of that kind's alerts is named as the kind is.
                url: `${repo.url}/security/${batch.kind}`,
                own: false,
                labels: [],
                assignees: [],
                createdAt: batch.at,
                updatedAt: batch.at,
                comments: 0,
                alerts,
                lane: `fix`,
                actions: [`fix`],
            },
        ];
    });
