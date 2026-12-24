import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { agentStatusMeta } from "../../../../models/agent-status/agentStatus-meta";
import { Conversation } from "../../../../models/conversations/session/conversation";
import { runningTurn } from "../../../../testing/runningTurn";
import { statusLabel } from "../../models/catalog";
import { statusLookOf } from "../statusLook";

// The header once drew the window's own status, which a reload resets: it said idle while the board said error, and a
// turn another window started never showed there at all. The card's word comes first, wherever there is a card.
afterEach(() => resetSandboxScope());

it(`takes the card's status over the window's own, which speaks only where there is no card`, () => {
    const chat = new Conversation(`c1`);
    const looks = (): string[] => [statusLookOf(chat, undefined).label, statusLookOf(chat, { status: `running` }).label, statusLookOf(chat, { status: `error` }).label];
    const board = [agentStatusMeta(`running`).label, agentStatusMeta(`error`).label];
    expect(looks()).toEqual([statusLabel(`idle`), ...board]);
    runningTurn(chat.turn);
    expect(looks()).toEqual([statusLabel(`streaming`), ...board]);
    chat.error.value = `The sandbox did not answer.`;
    expect(looks()).toEqual([statusLabel(`error`), ...board]);
});
