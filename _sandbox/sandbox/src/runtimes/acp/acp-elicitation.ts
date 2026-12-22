import type { CreateElicitationRequest, CreateElicitationResponse } from "@agentclientprotocol/sdk/unstable";
import { ELICITATION_DECLINED, elicitationForm } from "@intentic/acp-events/elicitation";
import type { Json, VendorQuestion } from "@intentic/acp-events/dialects";
import type { AskVia, Person } from "../../agent/person/person.js";

// ACP's form elicitation (`elicitation/create`, mode `form`) onto the question card every runtime shares. What the form
// asks and how its reply reads back as the agent's content is the shared reading (@intentic/acp-events `elicitationForm`,
// which a computer's turns ask through too). URL elicitation is never advertised, so it is declined. An unattended turn's
// card waits for the owner like any other card (agent-request.ts `unattended`).

// Puts one elicitation to the person and answers it from their reply. A dismissal, or the turn ending first, is the
// protocol's `cancel`.
export const answerElicitation = async (request: CreateElicitationRequest, person: Person, via: AskVia): Promise<CreateElicitationResponse> => {
    const form = elicitationForm(request);
    return form === undefined ? ELICITATION_DECLINED : form.answer(await person.ask({ questions: form.questions, consent: form.consent }, via));
};

// A question the agent asks through a request of its own (acp-events dialects `question`, Grok's ask-user tool), answered
// in the agent's own shape. The turn ending first is the agent's "nobody answered".
export const answerVendorQuestion = async (question: VendorQuestion, person: Person, via: AskVia): Promise<Json> =>
    question.answer(await person.ask({ questions: question.questions }, via));
