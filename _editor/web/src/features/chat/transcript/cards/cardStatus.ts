import type { CardStatus } from "../../../../components/ChatCard.vue";
import type { RequestDocument } from "@intentic/sandbox-contract/events/requests";
import type {
    TranscriptBrowserHelp,
    TranscriptCapabilityOffer,
    TranscriptCardOffer,
    TranscriptCredentialOffer,
    TranscriptPageAsk,
    TranscriptPaymentOffer,
    TranscriptPermission,
    TranscriptPlan,
    TranscriptQuestion,
    TranscriptTerminalHelp,
} from "@intentic/sandbox-contract/events/transcript";
import { t } from "@intentic/ui/i18n";
import { present } from "../../tools/toolPresentation";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";

// How each decision card signals it is over, replacing per-card v-if chains in ChatMessageView. `undefined` means still
// live. `done` means the thing happened, `gone` means it didn't: a denied permission and any cancelled card are `gone`,
// an always-allowed one is `done`.

export const planStatus = (plan: TranscriptPlan): CardStatus | undefined => {
    switch (plan.status) {
        case "approved":
            // Approved for a reader who was away, not by them: said on the card's own word.
            return { label: plan.night === undefined ? t(`chat.cardStatus.approved`) : t(`chat.cardStatus.approvedForYou`), tone: "done" };
        case "rejected":
            return { label: t(`chat.cardStatus.keptPlanning`), tone: "gone" };
        case "cancelled":
            return { label: t(`chat.cardStatus.stopped`), tone: "gone" };
        default:
            return undefined;
    }
};

export const questionStatus = (question: TranscriptQuestion): CardStatus | undefined => {
    // What was done with it while the reader was away, in the card's own word: the agent's recommendation picked, or the
    // question set aside for them, which no answer settled.
    const night = question.night?.outcome;
    if (question.status === "answered" && night === "picked") {
        return { label: t(`chat.cardStatus.pickedForYou`), tone: "done" };
    }
    if (question.status === "answered" && night === "saved") {
        return { label: t(`chat.cardStatus.savedForYou`), tone: "gone" };
    }
    switch (question.status) {
        case "answered":
            return { label: t(`chat.cardStatus.answered`), tone: "done" };
        case "cancelled":
            return { label: t(`chat.cardStatus.dismissed`), tone: "gone" };
        default:
            return undefined;
    }
};

// A page asked to be answered on ends as a question does: answered, or set aside.
export const pageAskStatus = (card: TranscriptPageAsk): CardStatus | undefined => {
    switch (card.status) {
        case "answered":
            return { label: t(`chat.cardStatus.answered`), tone: "done" };
        case "cancelled":
            return { label: t(`chat.cardStatus.dismissed`), tone: "gone" };
        default:
            return undefined;
    }
};

export const permissionStatus = (permission: TranscriptPermission): CardStatus | undefined => {
    switch (permission.status) {
        case "allowed":
            return { label: t(`chat.cardStatus.allowed`), tone: "done" };
        // An always-allow still counts as a yes; the grant lasts the rest of the turn without asking again.
        case "always":
            return { label: t(`chat.cardStatus.alwaysAllowed`), tone: "done" };
        // Answered by the conversation-wide yes: the one given on this card, or one already standing when it was raised.
        case "everything":
            return { label: t(`chat.cardStatus.everythingAllowed`), tone: "done" };
        case "denied":
            return { label: t(`chat.cardStatus.denied`), tone: "gone" };
        case "cancelled":
            return { label: t(`chat.cardStatus.stopped`), tone: "gone" };
        default:
            return undefined;
    }
};

// Browser captcha and terminal waiting prompt differ only in where the user goes, not in how the ask ends; one function
// covers both.
export const helpStatus = (help: TranscriptBrowserHelp | TranscriptTerminalHelp): CardStatus | undefined => {
    switch (help.status) {
        case "helped":
            return { label: t(`chat.cardStatus.helped`), tone: "done" };
        case "declined":
            return { label: t(`chat.cardStatus.couldntHelp`), tone: "gone" };
        case "cancelled":
            return { label: t(`chat.cardStatus.stopped`), tone: "gone" };
        default:
            return undefined;
    }
};

// Payment and credential release share the same three endings; whether money moved or who released it is the receipt's
// to say, not this chip. Credential differs only in who may press the buttons.
export const offerStatus = (offer: TranscriptPaymentOffer | TranscriptCardOffer | TranscriptCredentialOffer): CardStatus | undefined => {
    switch (offer.status) {
        case "approved":
            return { label: t(`chat.cardStatus.approved`), tone: "done" };
        case "skipped":
            return { label: t(`chat.cardStatus.skipped`), tone: "gone" };
        case "cancelled":
            return { label: t(`chat.cardStatus.notAnswered`), tone: "gone" };
        default:
            return undefined;
    }
};

// A card purchase ends as a payment's decision does, except where its card could not be made: then nothing can be bought
// with it, which the chip says rather than a bare "Approved". A card made is the receipt's to say (its last four digits).
export const cardOfferStatus = (offer: TranscriptCardOffer): CardStatus | undefined =>
    offer.receipt?.outcome === `failed` ? { label: t(`chat.cardStatus.noCard`), tone: "gone" } : offerStatus(offer);

// Names the destination in the reader's terms, since the risk depends on where the credential is going, not the lane
// name. Also keys off `kind`: a `session` release of a secret can't happen, secrets are only spent at exits.
export const credentialLane = (offer: TranscriptCredentialOffer["offer"]): string => {
    switch (offer.lane) {
        case "shell":
            return t(`chat.cardStatus.laneShell`);
        case "code":
            return t(`chat.cardStatus.laneCode`);
        case "browser":
            return t(`chat.cardStatus.laneBrowser`);
        case "otp":
            return t(`chat.cardStatus.laneOtp`);
        case "gateway":
            return t(`chat.cardStatus.laneGateway`);
        case "ssh":
            return t(`chat.cardStatus.laneSsh`);
        case "mcp":
            return t(`chat.cardStatus.laneMcp`);
        default:
            return offer.kind === "capability" ? t(`chat.cardStatus.laneCapability`) : t(`chat.cardStatus.laneCredential`);
    }
};

// Saying yes only starts setup elsewhere, so the outcome frame is read first when present. `connecting` produces no
// chip: the card isn't finished, it's waiting, and its own row shows a spinner.
export const capabilityStatus = (offer: TranscriptCapabilityOffer): CardStatus | undefined => {
    if (offer.outcome) {
        return offer.outcome.outcome === "connected"
            ? { label: t(`shared.connected`), tone: "done" }
            : { label: t(`chat.cardStatus.setupDidntFinish`), tone: "gone" };
    }
    switch (offer.status) {
        case "skipped":
            return { label: t(`chat.cardStatus.skipped`), tone: "gone" };
        case "cancelled":
            return { label: t(`chat.cardStatus.notAnswered`), tone: "gone" };
        default:
            return undefined;
    }
};

// Whether the row's own Write already draws a card's document, so the card opens it folded; a failed write never folds it.
export const documentDrawn = (message: ChatMessage, document: RequestDocument | undefined): boolean =>
    document !== undefined && (message.tools ?? []).some((tool) => present(tool).document?.path === document.path);

// Whether a carried document's title differs enough from its card's to need its own name row.
export const documentTitled = (cardTitle: string, carried: RequestDocument): boolean => carried.title.trim() !== cardTitle.trim();
