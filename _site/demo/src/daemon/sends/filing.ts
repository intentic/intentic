import type { Filing, FilingFolder, FilingRule, FilingTrial, NewFolder } from "@intentic/sandbox-contract/schemas/filing";
import { refuse } from "@intentic/contract-serve";
import { LOCAL_DECISION_MODELS } from "@intentic/sandbox-contract/models/endpoints/local-decision-models";
import { deskEdition } from "../../mode";
import { demoState } from "../../states";
import { DEMO_DAEMON_ORIGIN } from "../../transport";
import { localDecider } from "../account/capabilities";
import type { Doors } from "../doors";
import { pushRuntime } from "../runtimePush";
import { exists } from "../workspace/edits";
import { arrivedIn, hostOf, isLanded, land, landOnPc, moveLanded, restoreLanded, suggestLanded } from "./arrivals";

// FILING WHAT ARRIVES (contracts/downloads.contract.ts), as the decision model on a sandbox does it: by a folder's line and a
// file's name. Here the answers are written down beside the files; what moves, moves in the demo's own tree.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LOOKS_MS = 350;

const FOLDERS: readonly FilingFolder[] = [
    { path: `receipts`, line: `Bills and receipts from suppliers, by month`, from: `here`, holds: [`2026-09/rent.pdf`, `2026-09/clay-supplies.pdf`] },
    { path: `letters`, line: `Letters and forms, sent and received`, from: `here`, holds: [`landlord-notice.docx`, `market-application.pdf`] },
    { path: `newsletter/images`, line: `Pictures for the monthly newsletter`, from: `here`, holds: [`autumn-sale.jpg`, `blue-jug.jpg`] },
    { path: `newsletter`, holds: [`october.md`, `september.md`, `subscribers.csv`] },
    { path: `shop-site`, line: `The shop's website`, from: `readme`, holds: [`index.html`, `style.css`], asks: `backed-up` },
    { path: `web`, line: `The shop's web app`, from: `readme`, holds: [`package.json`, `README.md`], asks: `backed-up` },
    { path: `api`, line: `Orders, users and checkout`, from: `readme`, holds: [`package.json`], asks: `backed-up` },
    { path: `public`, holds: [`price-list.pdf`], asks: `published` },
];

// What arrived over the last days, with the folder each belongs in and whether the model would be sure of it.
interface Arrived {
    readonly name: string;
    readonly size: number;
    readonly ago: number;
    readonly host: string;
    readonly folder?: string;
    readonly sure?: true;
}
const ARRIVED: readonly Arrived[] = [
    { name: `Hendriks Glazes invoice 2026-10.pdf`, size: 91_300, ago: HOUR, host: `shop.hendriks-glazes.test`, folder: `receipts`, sure: true },
    { name: `autumn-market-stall-photo.jpg`, size: 2_410_000, ago: 3 * HOUR, host: `photos.harbour-market.test`, folder: `newsletter/images` },
    { name: `Rent statement October.pdf`, size: 44_600, ago: 5 * HOUR, host: `portal.keyhouse-lettings.test`, folder: `receipts`, sure: true },
    { name: `insurance-renewal-form.pdf`, size: 212_000, ago: DAY, host: `mail.north-mutual.test`, folder: `letters`, sure: true },
    { name: `glaze-recipes-cone-6.pdf`, size: 1_830_000, ago: DAY + 4 * HOUR, host: `claybook.test` },
    { name: `Raku firing schedule.xlsx`, size: 18_400, ago: 2 * DAY, host: `claybook.test` },
    { name: `kiln-controller-manual.pdf`, size: 6_120_000, ago: 3 * DAY, host: `kilnworks.test` },
    { name: `Clay Supplies receipt 88120.pdf`, size: 58_900, ago: 4 * DAY, host: `clay-supplies.test`, folder: `receipts`, sure: true },
];
const answerFor = (path: string): Arrived | undefined => ARRIVED.find(({ name }) => path.endsWith(`/${name}`));

const asked = demoState(`downloads`);
const filesArrived = asked !== undefined && asked !== `none`;

let on = asked === `filing`;
let reformat = on;
let dismissed = false;
let trial: FilingTrial | undefined;
let rules: FilingRule[] = asked === `filing` ? [{ id: `keyhouse`, host: `portal.keyhouse-lettings.test`, ext: `pdf`, folder: `receipts` }] : [];
const said = new Map<string, Pick<FilingFolder, `line` | `auto`>>();

const loose = (): string[] => arrivedIn(DEMO_DAEMON_ORIGIN).flatMap(({ id, folder }) => (folder === undefined ? [id] : []));

const guess = (path: string): void => {
    const answer = answerFor(path);
    suggestLanded(path, answer?.folder === undefined ? {} : { suggested: answer.folder, ...(answer.sure === undefined ? {} : { sure: answer.sure }) });
};
const looked = (paths: readonly string[], of: number): FilingTrial => {
    const answers = paths.map(answerFor);
    const counts = new Map<string, number>();
    for (const { folder } of answers.filter((answer) => answer?.sure === true && answer.folder !== undefined) as Required<Arrived>[]) {
        counts.set(folder, (counts.get(folder) ?? 0) + 1);
    }
    const filed = [...counts].map(([folder, count]) => ({ folder, count })).toSorted((a, b) => b.count - a.count);
    const suggested = answers.filter((answer) => answer?.folder !== undefined && answer.sure === undefined).length;
    const sure = filed.reduce((sum, { count }) => sum + count, 0);
    const changes = reformat
        ? answers.flatMap((answer) =>
              answer?.sure && answer.folder && answer.name.includes(` `)
                  ? [{ folder: answer.folder, before: answer.name, after: answer.name.toLowerCase().replaceAll(` `, `-`) }]
                  : [],
          )
        : [];
    return {
        changes,
        state: paths.length === of ? `done` : `running`,
        of,
        looked: paths.length,
        filed,
        suggested,
        left: paths.length - suggested - sure,
    };
};

if (filesArrived) {
    for (const { name, size, ago, host, folder, sure } of ARRIVED) {
        const how = { at: Date.now() - ago, origin: DEMO_DAEMON_ORIGIN, from: { kind: `web` as const, host } };
        // With filing on, all it was sure of but the last few are where they belong already.
        if (asked === `filing` && sure === true && ago < 2 * DAY) {
            if (name.startsWith(`Hendriks`)) {
                land(name.toLowerCase().replaceAll(` `, `-`), size, { ...how, original: name }, folder);
            } else {
                land(name, size, how, folder);
            }
        } else {
            const path = asked === `pc` ? landOnPc(name, size, how) : land(name, size, how);
            if (asked !== `offer` && asked !== `trying` && asked !== `pc`) {
                guess(path);
            }
        }
    }
    if (asked === `trying`) {
        trial = looked(loose().slice(0, 3), ARRIVED.length);
    } else if (asked === `tried`) {
        trial = looked(loose(), ARRIVED.length);
    }
}

const now = (): Filing => ({
    on,
    reformat,
    dismissed,
    model: {
        id: LOCAL_DECISION_MODELS[0]!.id,
        label: LOCAL_DECISION_MODELS[0]!.label,
        bytes: LOCAL_DECISION_MODELS[0]!.weightsBytes,
        state: localDecider().state,
    },
    // The ladder's Low, of which only the second is connected here (account/settings.ts).
    runsOn: [...localDecider().runsOn, { provider: `claude`, model: `claude-haiku-4-5-20251001` }],
    folders: FOLDERS.filter(({ path }) => exists(path) && (deskEdition || path !== `public`))
        .map((folder) => ({ ...folder, ...said.get(folder.path) }))
        .toSorted((a, b) => Number(a.line === undefined) - Number(b.line === undefined)),
    rules,
    writes: true,
    ...(trial === undefined ? {} : { trial }),
});
const moved = (): Filing => {
    pushRuntime(`downloads`);
    return now();
};

const LINES: Readonly<Record<string, string>> = { newsletter: `The monthly newsletter and who gets it`, public: `Files anyone with the link can read` };

export const filingDoors = {
    filing: () => now(),
    setFiling: (change) => {
        on = change.on ?? on;
        if (change.reformat !== undefined) {
            reformat = change.reformat;
            trial = undefined;
        }
        dismissed = change.dismissed ?? dismissed;
        if (change.on === true) {
            trial = undefined;
        }
        return moved();
    },
    setFolder: ({ path, line, auto }) => {
        said.set(path, { ...said.get(path), ...(line === undefined ? {} : { line: line === `` ? undefined : line }), ...(auto === undefined ? {} : { auto }) });
        return moved();
    },
    forgetRule: ({ id }) => {
        rules = rules.filter((rule) => rule.id !== id);
        return moved();
    },
    file: ({ path, folder }) => {
        if (!isLanded(path)) {
            refuse(`That file is not there any more.`, 404);
        }
        const host = hostOf(path);
        const to = moveLanded(path, folder);
        const ext = to.slice(to.lastIndexOf(`.`) + 1).toLowerCase();
        const rule = host === undefined ? undefined : { id: `${host}-${ext}`, host, ext, folder };
        if (rule !== undefined) {
            rules = [rule, ...rules.filter(({ id }) => id !== rule.id)];
        }
        pushRuntime(`downloads`);
        return { path: to, ...(rule === undefined ? {} : { rule }) };
    },
    restore: ({ path }) => {
        const to = restoreLanded(path) ?? refuse(`The original is no longer available.`, 409);
        pushRuntime(`downloads`);
        return { path: to };
    },
    tryFiling: () => {
        const paths = loose();
        trial = looked([], paths.length);
        const look = (at: number): void => {
            const path = paths[at];
            if (path === undefined) {
                return;
            }
            // The press that gets the model begins this too, and it looks at nothing until the model is here.
            const isHere = localDecider().state !== `loading`;
            if (isHere) {
                guess(path);
                trial = looked(paths.slice(0, at + 1), paths.length);
                pushRuntime(`downloads`);
            }
            setTimeout(() => look(isHere ? at + 1 : at), LOOKS_MS);
        };
        setTimeout(() => look(0), LOOKS_MS);
        return moved();
    },
    fileSuggested: () => {
        const sure = arrivedIn(DEMO_DAEMON_ORIGIN).filter((file) => file.sure === true);
        for (const { id, suggested } of sure) {
            if (suggested !== undefined) {
                moveLanded(id, suggested);
            }
        }
        pushRuntime(`downloads`);
        return { moved: sure.length };
    },
    writeLines: () => {
        for (const { path, line } of now().folders) {
            const written = LINES[path];
            if (line === undefined && written !== undefined) {
                said.set(path, { ...said.get(path), line: written });
            }
        }
        return moved();
    },
    suggestFolders: (): { folders: NewFolder[] } => {
        const files = loose().filter((path) => hostOf(path) === `claybook.test` || hostOf(path) === `kilnworks.test`);
        return { folders: files.length === 0 ? [] : [{ folder: `workshop`, line: `Glaze recipes, firing schedules and kiln manuals`, files }] };
    },
    makeFolder: ({ folder, line, files }) => {
        for (const path of files) {
            moveLanded(path, folder);
        }
        said.set(folder, { line });
        pushRuntime(`downloads`);
        return { moved: files.length };
    },
} satisfies Omit<Doors<`downloads`>, `list` | `stop`>;
