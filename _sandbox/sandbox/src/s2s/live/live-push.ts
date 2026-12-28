import { legacyPathOf, page } from "@intentic/sandbox-contract/app-routes";
import type { PushNotification } from "@intentic/sandbox-contract/schemas/push";
import { OPERATORS, peopleAudience } from "../../push/push-audience.js";
import type { PacedSender } from "../../push/pace/pace.js";
import type { ContactRow } from "../contacts/contacts-store.js";
import type { LiveRinging } from "./live-calls.js";

// A CALL ON A PHONE, and on a browser nobody is looking at: it rings there as it does in the open windows, for the people
// who may use the contact, and is taken back once it stops.

const tagOf = (call: LiveRinging): string => `call-${call.id}`;

const kindOf = (call: LiveRinging): string => (call.video ? "video call" : "voice call");

const callRings = (sandbox: string, call: LiveRinging): PushNotification => ({
    title: call.by,
    body: `${call.video ? "Video" : "Voice"} call from ${sandbox}`,
    url: legacyPathOf(page.messages(call.contact, { query: { call: call.id } })),
    tag: tagOf(call),
    requireInteraction: true,
    call: { id: call.id, video: call.video, until: call.until },
});

const callStopped = (call: LiveRinging, how: "answered" | "missed" | "declined"): PushNotification & { readonly tag: string } => ({
    title: call.by,
    body: how === "missed" ? `Missed ${kindOf(call)}` : how === "answered" ? "Answered" : "Declined",
    url: legacyPathOf(page.messages(call.contact)),
    tag: tagOf(call),
    silent: true,
});

export const livePushes = (sender: () => Pick<PacedSender, "notifyIfAway" | "withdraw">) => ({
    rings: (row: ContactRow, call: LiveRinging): void => {
        const to = row.scope.kind === "person" ? peopleAudience([row.scope.person]) : OPERATORS;
        void sender().notifyIfAway(callRings(row.name ?? row.document.name, call), to, { weight: "now" });
    },
    quiet: (call: LiveRinging, how: "answered" | "missed" | "declined"): void => {
        void sender().withdraw(callStopped(call, how));
    },
});
