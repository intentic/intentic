import type { AgentsArchive, AgentsArchivedQuery } from "@intentic/sandbox-contract/schemas/agents-list";
import type { Viewer } from "../auth/actor.js";
import { listedTo, provenanceOf } from "../auth/fleet-scope.js";
import type { Services } from "../composition.js";
import { writtenJson } from "../http/written-json.js";
import { opt } from "../opt.js";
import { loopTurns } from "../seams/loop-turns.js";
import { type ArchiveRead, type ArchiveView, archiveView } from "./archive-view.js";

// THE ARCHIVE READ (`agents.archived`). It was eight thousand cards built, checked and written out on every call, which
// held the daemon's one thread for half a second at a time (2026-12-30), and most calls were a page asking again for what
// it had. Each reader's archive is now kept as they are shown it (archive-view.ts), one who names the copy they hold is
// sent what moved in it, and a whole one is written out in slices.

// How many cards the kept views may hold together, the longest unread let go first: about 70 MB, at the 0.7 KB one held
// beside the registry's own card (measured over eight thousand, 2026-12-30).
const CARDS_KEPT = 100_000;

// About how much is written before it is handed on.
const PIECE_CHARS = 64 * 1024;

async function* spelled(rev: number, { tag, since, cards, gone }: ArchiveRead): AsyncGenerator<string> {
    const turn = loopTurns();
    // `held` is the live roster's (AgentsListSchema), which a reader older than its default still expects.
    const head = JSON.stringify({ rev, held: [], tag, ...(since === undefined ? {} : { since, gone }) });
    let piece = `${head.slice(0, -1)},"agents":[`;
    let comma = "";
    for (const { framed, board } of cards) {
        await turn();
        piece += comma + JSON.stringify({ ...framed, board });
        comma = ",";
        if (piece.length > PIECE_CHARS) {
            yield piece;
            piece = "";
        }
    }
    yield `${piece}]}`;
}

export const createArchiveReads = (services: Pick<Services, "agents">, cardsKept = CARDS_KEPT) => {
    // By everything framing reads of who asks (auth/actor.ts Viewer), so nobody is answered from a view that is not theirs.
    const views = new Map<string, ArchiveView>();
    const viewOf = async (caller: Viewer, since: string | undefined): Promise<ArchiveRead> => {
        const { tier, agents, areas, email } = caller;
        const viewer: Viewer = { tier, ...opt("agents", agents), ...opt("areas", areas), ...opt("email", email) };
        const key = JSON.stringify([tier, agents, areas, email]);
        const view = views.get(key) ?? archiveView(services.agents.archive, viewer);
        // Written again, so the map runs from the longest unread to this one.
        views.delete(key);
        views.set(key, view);
        try {
            return await view.read(since);
        } catch (error) {
            if (views.get(key) === view) {
                views.delete(key);
            }
            throw error;
        } finally {
            letGo();
        }
    };
    const letGo = (): void => {
        let kept = [...views.values()].reduce((sum, view) => sum + view.size(), 0);
        for (const [key, view] of views) {
            if (kept <= cardsKept || views.size === 1) {
                break;
            }
            views.delete(key);
            kept -= view.size();
        }
    };
    const idsFor = async (caller: Viewer): Promise<string[]> => {
        const turn = loopTurns();
        const ids: string[] = [];
        // As it stands now: one written while this waits is filed anew at the end, and would be met twice.
        const filed = [...services.agents.archive.ids()];
        for (const id of filed) {
            await turn();
            const entry = services.agents.entry(id);
            if (entry?.archivedAt !== undefined && listedTo(caller, provenanceOf(entry))) {
                ids.push(id);
            }
        }
        return ids;
    };
    return async (caller: Viewer, asked: AgentsArchivedQuery | undefined): Promise<AgentsArchive> => {
        if (asked?.only === "ids") {
            return { agents: [], rev: services.agents.revision(), held: [], ids: await idsFor(caller) };
        }
        const read = await viewOf(caller, asked?.since);
        return writtenJson(spelled(services.agents.revision(), read));
    };
};
