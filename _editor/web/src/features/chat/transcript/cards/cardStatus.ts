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

const done = (label: string): CardStatus => ({ label, tone: "done" });
const gone = (label: string): CardStatus => ({ label, tone: "gone" });

export const planStatus = (plan: TranscriptPlan): CardStatus | undefined => {
    switch (plan.status) {
        case "approved":
            // Approved for a reader who was away, not by them: said on the card's own word.
            return done(plan.night === undefined ? t(`chat.cardStatus.approved`) : t(`chat.cardStatus.approvedForYou`));
        case "rejected":
            return gone(t(`chat.cardStatus.keptPlanning`));
        case "cancelled":
            return gone(t(`chat.cardStatus.stopped`));
        default:
            return undefined;
    }
};

// A question, or a page asked to be answered on: answered, or set aside.
export const pageAskStatus = ({ status }: Pick<TranscriptPageAsk, "status">): CardStatus | undefined => {
    switch (status) {
        case "answered":
            return done(t(`chat.cardStatus.answered`));
        case "cancelled":
            return gone(t(`chat.cardStatus.dismissed`));
        default:
            return undefined;
    }
};

export const questionStatus = (question: TranscriptQuestion): CardStatus | undefined => {
    // What was done with it while the reader was away, in the card's own word: the agent's recommendation picked, or the
    // question set aside for them, which no answer settled.
    const night = question.status === "answered" ? question.night?.outcome : undefined;
    if (night === "picked") {
        return done(t(`chat.cardStatus.pickedForYou`));
    }
    return night === "saved" ? gone(t(`chat.cardStatus.savedForYou`)) : pageAskStatus(question);
};

export const permissionStatus = (permission: TranscriptPermission): CardStatus | undefined => {
    switch (permission.status) {
        case "allowed":
            return done(t(`chat.cardStatus.allowed`));
        // An always-allow still counts as a yes; the grant lasts the rest of the turn without asking again.
        case "always":
            return done(t(`chat.cardStatus.alwaysAllowed`));
        // Answered by the conversation-wide yes: the one given on this card, or one already standing when it was raised.
        case "everything":
            return done(t(`chat.cardStatus.everythingAllowed`));
        case "denied":
            return gone(t(`chat.cardStatus.denied`));
        case "cancelled":
            return gone(t(`chat.cardStatus.stopped`));
        default:
            return undefined;
    }
};

// Browser captcha and terminal waiting prompt differ only in where the user goes, not in how the ask ends; one function
// covers both.
export const helpStatus = (help: TranscriptBrowserHelp | TranscriptTerminalHelp): CardStatus | undefined => {
    switch (help.status) {
        case "helped":
            return done(t(`chat.cardStatus.helped`));
        case "declined":
            return gone(t(`chat.cardStatus.couldntHelp`));
        case "cancelled":
            return gone(t(`chat.cardStatus.stopped`));
        default:
            return undefined;
    }
};

// Payment and credential release share the same three endings; whether money moved or who released it is the receipt's
// to say, not this chip. Credential differs only in who may press the buttons.
export const offerStatus = (offer: TranscriptPaymentOffer | TranscriptCardOffer | TranscriptCredentialOffer): CardStatus | undefined => {
    switch (offer.status) {
        case "approved":
            return done(t(`chat.cardStatus.approved`));
        case "skipped":
            return gone(t(`chat.cardStatus.skipped`));
        case "cancelled":
            return gone(t(`chat.cardStatus.notAnswered`));
        default:
            return undefined;
    }
};

// A card purchase ends as a payment's decision does, except where its card could not be made: then nothing can be bought
// with it, which the chip says rather than a bare "Approved". A card made is the receipt's to say (its last four digits).
export const cardOfferStatus = (offer: TranscriptCardOffer): CardStatus | undefined =>
    offer.receipt?.outcome === `failed` ? gone(t(`chat.cardStatus.noCard`)) : offerStatus(offer);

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
            ? done(t(`shared.connected`))
            : gone(t(`chat.cardStatus.setupDidntFinish`));
    }
    switch (offer.status) {
        case "skipped":
            return gone(t(`chat.cardStatus.skipped`));
        case "cancelled":
            return gone(t(`chat.cardStatus.notAnswered`));
        default:
            return undefined;
    }
};

// Whether the row's own Write already draws a card's document, so the card opens it folded; a failed write never folds it.
export const documentDrawn = (message: ChatMessage, document: RequestDocument | undefined): boolean =>
    document !== undefined && (message.tools ?? []).some((tool) => present(tool).document?.path === document.path);

// Whether a carried document's title differs enough from its card's to need its own name row.
export const documentTitled = (cardTitle: string, carried: RequestDocument): boolean => carried.title.trim() !== cardTitle.trim();
