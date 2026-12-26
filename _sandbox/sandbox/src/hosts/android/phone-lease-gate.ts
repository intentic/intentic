import { parseHostConnection } from "@intentic/sandbox-contract/schemas/hosts";
import type { Services } from "../../composition.js";
import type { PeerCallGate } from "../../peers/peer-routes.js";
import { phoneInCall } from "./phone-in-call.js";
import { type PhoneBusy, type PhoneLeases, WAIT_MS } from "./phone-leases.js";

// A CALL THAT USES A PHONE TAKES ITS TURN AT IT (phone-leases.ts), once the owner's policy has let it through: a card may
// wait an hour for its yes, and nobody's hold on the phone should run meanwhile. A call no conversation made (a person's
// own terminal, the Apps view) is the owner using their phone, and is not held up.

export interface PhoneLeaseGateDeps {
    readonly phoneLeases: Pick<PhoneLeases, "take">;
    readonly titleOf: (conversationId: string) => string | undefined;
    readonly now: () => number;
}

const spoken = (ms: number): string => {
    const seconds = Math.max(0, Math.round(ms / 1000));
    return seconds < 90 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
};

// What the agent reads when the phone did not come free while its call waited.
// Another sandbox's conversation is never named: sandboxes on one computer can be different people's.
const holderWords = (by: string | undefined, titleOf: (conversationId: string) => string | undefined): string => {
    if (by === undefined) {
        return "a conversation in another sandbox";
    }
    const title = titleOf(by);
    return `conversation ${by}${title === undefined ? "" : ` ("${title}")`}`;
};

const busyWords = (busy: PhoneBusy, titleOf: (conversationId: string) => string | undefined, now: number): string => {
    const line = busy.ahead === 0 ? "This conversation is next." : `${busy.ahead} in line before this conversation.`;
    return (
        `Not sent: the phone is in use by ${holderWords(busy.by, titleOf)}, since ${spoken(now - busy.since)} ago. ` +
        `This call waited ${spoken(WAIT_MS)} in line. The phone comes free when that conversation's turn ends, or in ${spoken(busy.until - now)} unless it uses it again. ` +
        `${line} Its place is kept for ${spoken(busy.placeUntil - now)}; another call goes on waiting in it.`
    );
};

export const withPhoneLease =
    ({ phoneLeases, titleOf, now }: PhoneLeaseGateDeps, gate: PeerCallGate): PeerCallGate =>
    async (payload, call) => {
        const judged = await gate(payload, call);
        if (call.conversationId === undefined || (judged !== undefined && "refusal" in judged)) {
            return judged;
        }
        const phone = phoneInCall(payload);
        if (phone === undefined) {
            return judged;
        }
        const machine = parseHostConnection(call.id).card;
        const busy = await phoneLeases.take({ machine, ...phone, conversationId: call.conversationId });
        return busy === undefined ? judged : { refusal: busyWords(busy, titleOf, now()) };
    };

/** The gate both doors onto a computer put a call through: the owner's policy, then its turn at the phone it uses. */
export const phoneLeaseGate = (services: Pick<Services, "phoneLeases" | "agents">, gate: PeerCallGate): PeerCallGate =>
    withPhoneLease({ phoneLeases: services.phoneLeases, titleOf: (id) => services.agents.entry(id)?.social.title?.text, now: Date.now }, gate);
