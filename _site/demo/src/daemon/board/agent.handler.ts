import { clearingSentDraft } from "./drafts";
import { homeSandboxOf } from "../../fixture/home/sandboxAt";
import { demoRefusals } from "../account/accounts";
import { pick, queueDoors, rerouteTurn, sayOrBook, stopOrCallBack, switchAccount } from "./queue";
import { readQuestionDraft, writeQuestionDraft } from "./questionDrafts";
import { routeChat } from "./chatRoute";
import { rewindRecord } from "./transcriptEdits";
import { attach, chooseHandoff, nextMessage, reply, resumeTurn } from "./turns";
import type { Doors } from "../doors";

const DEMO_COMMANDS = [
    { name: `plan`, description: `Think a change through before touching anything` },
    { name: `review`, description: `Review the working diff` },
    { name: `test`, description: `Run the affected tests`, hint: `[path]` },
];

export const agentDoors = {
    run: (input, call) => clearingSentDraft(sayOrBook)(input, homeSandboxOf(call.url)),
    ...queueDoors,
    switchAccount,
    pick,
    attach: ({ conversationId }, call) => attach(conversationId, homeSandboxOf(call.url)),
    reply,
    // A pending question's partial answer, held until the question is answered (questionDrafts.ts).
    questionDraft: ({ requestId }) => readQuestionDraft(requestId),
    writeQuestionDraft: ({ requestId, base, draft }) => writeQuestionDraft(requestId, base, draft),
    steer: () => ({ delivered: `steered` as const }),
    stop: (input, call) => stopOrCallBack(input, homeSandboxOf(call.url)),
    rerouteTurn: (input, call) => rerouteTurn(input, homeSandboxOf(call.url)),
    resume: (input, call) => resumeTurn(input, homeSandboxOf(call.url)),
    chooseHandoff,
    nextMessage,
    rewind: (input, call) => rewindRecord(input, homeSandboxOf(call.url)),
    routeChat,
    commands: () => ({ commands: DEMO_COMMANDS }),
    refusals: demoRefusals,
} satisfies Doors<`agent`>;
