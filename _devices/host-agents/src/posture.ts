import { bypassModeOf, planModeOf, type SessionModes } from "@intentic/acp-events/modes";
import type { PermissionMode } from "@intentic/sandbox-contract/schemas/agent";

// HOW MUCH AN AGENT ON THIS COMPUTER ASKS, and which of its own modes says so. The reader's three answers are the
// contract's: run without asking, which every conversation starts with, ask first, or plan first. Asking is a mark on the
// conversation (store.ts `asks`), so it holds from one message to the next and can be put on or taken off while a turn
// runs.

// Lower-cased with punctuation and spacing dropped, as the shared mode reading compares names.
const normalized = (text: string): string => text.toLowerCase().replaceAll(/[^a-z0-9]/g, ``);
const named = (modes: SessionModes, names: ReadonlySet<string>): string | undefined =>
    modes.available.find((mode) => names.has(normalized(mode.id)) || names.has(normalized(mode.name)))?.id;

// The mode in which an agent asks before it changes anything, by the names harnesses give it (Claude Code's `default`,
// shown as Manual; Devin's `ask`).
const ASKS = new Set([`default`, `manual`, `ask`, `alwaysask`, `askbeforeedits`]);
// The mode in which it edits files without asking and still asks before it runs a command.
const ACCEPTS_EDITS = new Set([`acceptedits`, `autoedit`, `autoacceptedits`]);

/**
 * The agent's own modes for a posture, best first:
 * - `plan`: its read-only planning mode, where it has one;
 * - `bypassPermissions`: its run-without-asking mode; where it has none, or refuses it (Claude Code withholds its own
 *   from root, and an organisation can switch it off), the one that asks least. Whatever it then still asks is answered
 *   yes for the reader (asks.ts), so the posture is the same either way;
 * - `default`, or nothing named: the mode in which it asks first.
 * Without the mode asked for, the asking one; without that, the agent's own default as its session first stated it,
 * which the shared reading already keeps off any bypass or plan mode.
 */
export const hostModesFor = (modes: SessionModes, permissionMode: PermissionMode | undefined): readonly string[] => {
    const asks = named(modes, ASKS) ?? modes.home;
    if (permissionMode === `plan`) {
        return [planModeOf(modes) ?? asks];
    }
    if (permissionMode !== `bypassPermissions`) {
        return [asks];
    }
    return [...new Set([bypassModeOf(modes), named(modes, ACCEPTS_EDITS), asks].filter((mode) => mode !== undefined))];
};
