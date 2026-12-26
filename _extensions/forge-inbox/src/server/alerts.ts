import type { Alert, AlertKind, Item, RepoState } from "../wire.js";
import type { State } from "./state.js";

/* GITHUB'S SECURITY ALERTS, A BATCH AN AGENT (2026-12-22). A malware alert is rare and urgent, so it is handed over the
   round it is read. Code scanning alerts are many and slow: once a day a repository's new ones go to one agent together,
   the worst first, at most twenty. Each batch is an item of the board like any other, so what the shared rule gives an
   issue holds here (auto.ts): one agent, started once, never again on the same alerts.

   Why by the day. On intentic/intentic, 1032 code scanning alerts in 137 days, replayed: an agent an alert is 903
   agents, one a push 315, one a day 118. An agent's opening, its checks and its review cost the same for one alert as for
   ten. Past about twenty the conversation carries every earlier alert through each call, and costs more again.

   Why no quicker lane for a critical one. Of 42 critical alerts there, 36 were dismissed as not real and one was fixed.

   VULNERABLE PACKAGES go out by the same day (2026-12-26), counted by package: one upgrade settles every advisory on a
   package, so all of a package's alerts go together however many they are.

   WHAT WAITS FOR THE NEXT BATCH is an item too, with no press and nobody's move: until 2026-12-26 it was shown nowhere,
   and ten open alerts looked like none.

   Rejected: waiting for the last batch to be settled before cutting the next, since one alert nobody dismisses would
   then hold back every later one, in silence. */

type Batches = State[`batches`];

const DAY_MS = 24 * 60 * 60_000;
const ALERT_POLICY: Readonly<Record<AlertKind, { readonly everyMs: number; readonly atMost: number }>> = {
    malware: { everyMs: 0, atMost: Number.POSITIVE_INFINITY },
    dependabot: { everyMs: DAY_MS, atMost: 20 },
    "code-scanning": { everyMs: DAY_MS, atMost: 20 },
};
const KINDS: readonly AlertKind[] = [`malware`, `dependabot`, `code-scanning`];

// Worst first; within a severity a rule's alerts sit together, since they are usually settled the same way.
const SEVERITIES: readonly Alert[`severity`][] = [`critical`, `high`, `medium`, `low`];
const worstFirst = (left: Alert, right: Alert): number =>
    SEVERITIES.indexOf(left.severity) - SEVERITIES.indexOf(right.severity) ||
    left.rule.localeCompare(right.rule) ||
    (left.path ?? ``).localeCompare(right.path ?? ``) ||
    left.number - right.number;

// The alerts in the order they go out, in the units a batch is counted by: an alert, or for a vulnerable package all of
// its alerts, the package with the worst one first.
const unitsOf = (kind: AlertKind, alerts: readonly Alert[]): Alert[][] => {
    const sorted = alerts.toSorted(worstFirst);
    return kind === `dependabot` ? [...Map.groupBy(sorted, (alert) => alert.rule).values()] : sorted.map((alert) => [alert]);
};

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
            const alerts = unitsOf(kind, waiting)
                .slice(0, atMost)
                .flat()
                .map((alert) => alert.number);
            next[`${repo}:${kind}:${Math.max(...alerts)}`] = { repo, kind, at: now, alerts };
        }
    }
    return next;
};

// What a batch is about, the first few named: its packages, the worst first, or its rules, the most frequent first
// (`js/file-system-race ×3, js/bad-tag-filter +2`).
const NAMED = 3;
const aboutOf = (kind: AlertKind, alerts: readonly Alert[]): string => {
    const counts = new Map<string, number>();
    for (const alert of alerts) {
        counts.set(alert.rule, (counts.get(alert.rule) ?? 0) + 1);
    }
    const names =
        kind === `dependabot`
            ? [...counts.keys()]
            : [...counts].toSorted((left, right) => right[1] - left[1]).map(([rule, count]) => (count === 1 ? rule : `${rule} ×${count}`));
    return `${names.slice(0, NAMED).join(`, `)}${names.length > NAMED ? ` +${names.length - NAMED}` : ``}`;
};

/** Each batch of `repo` with an alert still open, as an item: its open alerts, and the agent press as its only one. The
 *  alerts in no batch are one item a kind, which takes no press before `batchAt`. */
export const batchItems = (batches: Batches, repo: RepoState, open: readonly Alert[]): Item[] => {
    const itemOf = (kind: AlertKind, held: readonly Alert[], rest: Pick<Item, `id` | `number` | `createdAt` | `lane` | `actions` | `batchAt`>): Item => {
        const alerts = unitsOf(kind, held).flat();
        return {
            repo: repo.repo,
            host: repo.host,
            project: repo.project,
            kind,
            title: aboutOf(kind, alerts),
            // GitHub's page of that kind's alerts is named as the kind is.
            url: `${repo.url}/security/${kind}`,
            own: false,
            labels: [],
            assignees: [],
            updatedAt: rest.createdAt,
            comments: 0,
            alerts,
            ...rest,
        };
    };
    const own = Object.entries(batches).filter(([, batch]) => batch.repo === repo.repo);
    const cut = own.flatMap(([id, batch]): Item[] => {
        const held = open.filter((alert) => alert.kind === batch.kind && batch.alerts.includes(alert.number));
        return held.length === 0 ? [] : [itemOf(batch.kind, held, { id, number: Math.max(...batch.alerts), createdAt: batch.at, lane: `fix`, actions: [`fix`] })];
    });
    const waiting = KINDS.flatMap((kind): Item[] => {
        const ofKind = own.filter(([, batch]) => batch.kind === kind).map(([, batch]) => batch);
        const taken = new Set(ofKind.flatMap((batch) => batch.alerts));
        const held = open.filter((alert) => alert.kind === kind && !taken.has(alert.number));
        if (held.length === 0) {
            return [];
        }
        const last = Math.max(...ofKind.map((batch) => batch.at));
        const number = Math.max(...held.map((alert) => alert.number));
        return [itemOf(kind, held, { id: `${repo.repo}:${kind}:waiting`, number, createdAt: last, lane: `others`, actions: [], batchAt: last + ALERT_POLICY[kind].everyMs })];
    });
    return [...cut, ...waiting];
};
