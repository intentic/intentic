import type { InboxFinding, InboxSource } from "@intentic/extension-api";
import type { InboxRow } from "./inboxSources";
import { findingMatches, owedFindings } from "./owedFindings";

// Which findings the board's card in Attention holds: the reader's move, and nothing the board shows elsewhere.

const source: InboxSource = { view: `forge-inbox`, findings: () => [], open: () => undefined };
const row = (id: string, over: Partial<InboxFinding> = {}): InboxRow => ({ key: id, owner: `forge`, source, finding: { id, facet: `forge`, title: id, move: `you`, severity: `info`, ...over } });
const agent = (conversationId: string, stance: NonNullable<InboxFinding["agent"]>["stance"]) => ({ conversationId, stance, label: stance });

it(`keeps the reader's move alone, less what waits for the night and what its agent's own card asks`, () => {
    const rows = [
        row(`nobody`, { startsAs: `forge-nobody` }),
        row(`tonight`, { startsAs: `forge-tonight` }),
        row(`asked`, { agent: agent(`forge-asked`, `needs-you`) }),
        // Its agent stopped, or left a step of the reader's, and its card says nothing of it.
        row(`handed-back`, { agent: agent(`forge-back`, `ended`) }),
        row(`fixing`, { move: `agent`, agent: agent(`forge-fixing`, `working`) }),
        row(`theirs`, { move: `others` }),
    ];
    const board = { tonight: new Set([`forge-tonight`]), asking: new Set([`forge-asked`]) };
    expect(owedFindings(rows, board).map(({ key }) => key)).toEqual([`nobody`, `handed-back`]);
});

it(`answers the board's search by what its row shows`, () => {
    const found = row(`a`, { title: `Refund goes out twice`, where: `shop-web`, ref: `#212`, outcome: { step: `Add the DNS record` } });
    expect([`refund`, `shop-web`, `#212`, `dns`, `checkout`].map((needle) => findingMatches(found, needle, false))).toEqual([true, true, true, true, false]);
});
