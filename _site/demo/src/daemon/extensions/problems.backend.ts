import type { RawContext } from "@intentic/contract-serve";
import { demoState } from "../../states";
import { json } from "../../transport";
import { capabilityList } from "../account/capabilities";
import { putCard, workCard } from "../board/workCards";
import { type DemoFinding, HOST, postHogFindings, PROJECT } from "./problems.posthog";
import { demoWatches, watchedFindings } from "./problems.watched";

// The problems extension's backend namespace (its src/server/routes.ts): what is wrong with the services acme-shop runs, and
// with the shop itself once PostHog is connected. A press answers as the backend would: an agent put on one is a card on
// the board, hiding one puts it out of sight, and marking fixed, snoozing or dismissing takes it off.
const PROBLEMS = `/x/intentic.problems`;

// The worst first, whoever told it.
const SEVERITIES = [`critical`, `warning`, `info`];
const seed = (now: number): DemoFinding[] => [...watchedFindings(now), ...postHogFindings(now)].toSorted((left, right) => SEVERITIES.indexOf(left.severity) - SEVERITIES.indexOf(right.severity));

let findings: DemoFinding[] | undefined;
let wired = false;
const current = (): DemoFinding[] => (findings ??= seed(Date.now()));

const WATCHED: ReadonlySet<string> = new Set([`check`, `feed`]);
const postHog = (): string | undefined => capabilityList().capabilities.find((card) => card.kind === `cli` && card.config[`provider`] === `posthog`)?.id;

const asked = demoState(`problems`);
const snapshot = () => {
    if (asked === `clear`) {
        return { connections: [], watches: demoWatches().map((each) => ({ ...each, state: `ok` })), findings: [] };
    }
    const connection = postHog();
    const connections = connection === undefined ? [] : [{ id: connection, host: HOST, project: `Acme Shop`, projectId: PROJECT, polledAt: Date.now() - 3 * 60_000, problems: [], wired }];
    return { connections, watches: demoWatches(), findings: current().filter((each) => connection !== undefined || WATCHED.has(each.source)) };
};

const change = (id: string, patch: Partial<DemoFinding>): void => {
    findings = current().map((each) => (each.id === id ? { ...each, ...patch } : each));
};

// One press on one finding, as the view sends it (`/findings/<id>/<verb>`).
const press = (id: string, verb: string): Response => {
    const target = current().find((each) => each.id === id);
    if (target === undefined) {
        return json({ error: `that problem is no longer open; read the board again` }, 404);
    }
    if (verb === `hide` || verb === `show`) {
        change(id, { hidden: verb === `hide`, actions: [`fix`, verb === `hide` ? `show` : `hide`] });
        return json({ ok: true });
    }
    if (verb !== `fix`) {
        findings = current().filter((each) => each.id !== id);
        return json({ ok: true });
    }
    const watched = WATCHED.has(target.source);
    const conversationId = watched ? id : `health-${target.sourceId}`;
    const title = watched ? target.title : `${target.lane === `decide` ? `Decide` : `Fix`}: ${target.title}`;
    putCard(workCard({ id: conversationId, title, now: Date.now(), startIn: `web`, todo: watched ? `Read what the check saw` : `Read what PostHog measured` }));
    change(id, { agent: { conversationId, attempt: 1, stance: `working`, label: `Agent working`, said: `working`, hint: `An agent is working on this.` } });
    return json({ conversationId });
};

// The demo's routes are exact paths, and its findings are known before anything is read: one route per finding and press,
// the id percent-encoded as the view's `encodeURIComponent` sends it.
const presses = Object.fromEntries(
    seed(0).flatMap(({ id }) =>
        [`fix`, `resolve`, `snooze`, `dismiss`, `hide`, `show`].map((verb) => [`POST ${PROBLEMS}/findings/${encodeURIComponent(id)}/${verb}`, () => press(id, verb)] as const),
    ),
);

export const problemsBackend = {
    [`GET ${PROBLEMS}/snapshot`]: () => json(snapshot()),
    [`POST ${PROBLEMS}/refresh`]: () => json(snapshot()),
    [`POST ${PROBLEMS}/connections/posthog/wire`]: () => {
        wired = true;
        findings = current().filter((each) => !(each.source === `setup` && each.kind === `alerts`));
        return json({ created: 3 });
    },
    ...presses,
} satisfies Readonly<Record<string, (context: RawContext) => Response>>;
