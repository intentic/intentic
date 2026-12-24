import type { SandboxSummary } from "@intentic/api-contract";
import { isLocalFolderRow } from "../../../app/environments/local";

// The sandbox list is two lists: ones that have checked in (switchable) and ones that never have (unfinished, no daemon
// to select). `lastSeenAt` is the test, stamped once and never un-happening; a merely down sandbox keeps its stamp and
// stays switchable.
export const connectedSandboxes = (rows: readonly SandboxSummary[]): readonly SandboxSummary[] => rows.filter((entry) => entry.lastSeenAt !== null);

// THE SANDBOXES A PERSON CAN GO TO, the one list every place that offers them draws from: the switcher (and its Alt+N
// chords), the phone's menu and the home rail. The checked-in half above, less a desktop folder window's own folder,
// which the app lists first (desktop-app local/platform.ts) and which is the place that window already stands on.
// Each surface used to filter for itself, and the home rail filtered nothing: a setup never finished, or the folder's
// own row, showed there as a tile that could only open onto "This sandbox is not connected" (2026-10-22).
export const switchableSandboxes = (rows: readonly SandboxSummary[]): readonly SandboxSummary[] =>
    connectedSandboxes(rows).filter((entry) => !isLocalFolderRow(entry.id));

// Only the reader's own: finishing a setup means opening /setup on it, which resumes nothing but an owner's row and starts
// a fresh sandbox on the reader's account for anyone else's (setupArrival.ts `rowToOpen`). A shared sandbox its owner has
// not finished is not an errand its members can run.
export const unfinishedSandboxes = (rows: readonly SandboxSummary[]): readonly SandboxSummary[] =>
    rows.filter((entry) => entry.lastSeenAt === null && entry.tier === `owner`);

// THE ROWS HOME MAY FINISH IN PLACE (`?finish=<id>`): a setup left unfinished, and a sandbox of the reader's own whose
// container its machine reported deleted (`removedAt`). The second is the removed notice's "Set it up again"
// (connectionNotice.ts): it has checked in before, so it is not unfinished, and Home used to find nothing to finish and
// put its own chat back, which left the press doing nothing. Its row is resumed like an unfinished one, a fresh setup
// code under the same name and address (the platform mints one for any row its owner holds, removed or not). `again`: the
// reader pressed to run a connected sandbox's setup again (finishOnHome.ts `setUpAgainOnHome`), so any row of theirs is one.
export const finishableSandboxes = (rows: readonly SandboxSummary[], again = false): readonly SandboxSummary[] =>
    rows.filter((entry) => entry.tier === `owner` && (again || entry.lastSeenAt === null || (entry.removedAt ?? null) !== null));
