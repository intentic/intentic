import { t } from "./i18n.js";
import { type Alert, alertName, type Item } from "./wire";

/* WHAT OPENS UNDER A BATCH OF SECURITY ALERTS (2026-12-30): a line a problem, never a line an alert. The reader decides one
   thing here, whether it is worth an agent or a look, so a line says how bad, what, and where or which update settles it.
   The rule's id, the scanner's report and the advisory's text are the agent's to read (server/alert-brief.ts) and one
   press away on GitHub: until then each alert drew all three, and the owner's verdict was that nobody would read it. */

export interface AlertLine {
    readonly name: string;
    readonly severity: Alert[`severity`];
    // Where it is, or for a package the update that settles it; nothing for one about the repository as a whole.
    readonly note: string | undefined;
    // Its page on GitHub, or the list of them where the line stands for several.
    readonly url: string;
}

const VERSIONS = new Intl.Collator(`en`, { numeric: true });
// The files a line names before it counts the rest.
const PLACES = 2;

const placesOf = (alerts: readonly Alert[]): string | undefined => {
    const places = new Set(alerts.flatMap(({ path, line }) => (path === undefined ? [] : [`${path.slice(path.lastIndexOf(`/`) + 1)}${line === undefined ? `` : `:${line}`}`])));
    return places.size === 0 ? undefined : `${[...places].slice(0, PLACES).join(`, `)}${places.size > PLACES ? ` +${places.size - PLACES}` : ``}`;
};

// One upgrade settles every alert of a package: the highest first fix, unless one of them has none yet.
const updateOf = (alerts: readonly Alert[]): string => {
    const fixes = alerts.map((alert) => alert.fixedIn).filter((version) => version !== undefined);
    const version = fixes.length < alerts.length ? undefined : fixes.toSorted(VERSIONS.compare).at(-1);
    return [version === undefined ? t(`package.noFix`) : t(`package.update`, { version }), ...(alerts.every((alert) => alert.dev === true) ? [t(`package.dev`)] : [])].join(` · `);
};

/** A batch's lines, in the order its alerts come: the worst first. */
export const alertLinesOf = (item: Pick<Item, `kind` | `url` | `alerts`>): AlertLine[] =>
    [...Map.groupBy(item.alerts ?? [], alertName)].flatMap(([name, own]) => {
        const [worst] = own;
        if (worst === undefined) {
            return [];
        }
        const [field, filter] = item.kind === `code-scanning` ? [`query`, `rule`] : [`q`, `package`];
        return [
            {
                name,
                severity: worst.severity,
                note: item.kind === `dependabot` ? updateOf(own) : placesOf(own),
                url: own.length === 1 ? worst.url : `${item.url}?${new URLSearchParams({ [field]: `is:open ${filter}:${worst.rule}` }).toString()}`,
            },
        ];
    });
