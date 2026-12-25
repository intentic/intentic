import type { IconName } from "@intentic/extension-ui";
import type { PortSummary } from "@intentic/sandbox-contract/schemas/ports";
import { t } from "./i18n.js";

// Origin marks must match the corresponding section's icon.
export const ORIGIN_ICONS = {
    terminal: `terminal`,
    agent: `robot`,
    panel: `play`,
    extension: `extensions`,
    container: `box`,
    sandbox: `server`,
    unknown: `question-circle`,
} as const satisfies Record<PortSummary[`origin`], IconName>;

// The facts the headline does not show, in the order somebody debugging asks for them. Always four rows, so an absent one
// reads as "we looked and there was nothing" rather than as a row that quietly went missing.
export const portFacts = (entry: PortSummary): string[][] => [
    [t(`portRow.command`), entry.command ?? t(`portRow.commandUnreadable`)],
    [t(`portRow.folder`), entry.cwd ?? t(`portRow.notReadable`)],
    [t(`portRow.terminal`), entry.session ?? t(`portRow.noTerminal`)],
    [t(`portRow.address`), `${entry.host}:${entry.port}${entry.pid === undefined ? `` : `  ·  ${t(`portRow.process`, { pid: entry.pid })}`}`],
];
