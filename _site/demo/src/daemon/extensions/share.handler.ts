import { refuse } from "@intentic/contract-serve";
import { turnOutline } from "@intentic/sandbox-contract/share/turns";
import { transcriptFor } from "../../fixture/transcripts";
import { roster } from "../board/roster";
import type { Doors } from "../doors";

// The Share dialog's list of a conversation's turns to pick from, as the sandbox's own share.turns lists them. What is
// shared is `shareLinks`' (share-links.handler.ts); the rest of this group is older editors' (unserved.ts).
export const shareDoors = {
    turns: ({ id }) => {
        if (!roster.agents.some((agent) => agent.id === id)) {
            refuse(`unknown conversation`, 404);
        }
        return { turns: turnOutline(transcriptFor(id, `shop`).messages) };
    },
} satisfies Doors<`share`>;
