import type { PushNotification } from "@intentic/sandbox-contract/schemas/push";
import { unstubbed } from "@intentic/testing";
import { type Audience, OPERATORS, peopleAudience } from "../../push/push-audience.js";
import type { ContactRow } from "../contacts/contacts-store.js";
import type { LiveRinging } from "./live-calls.js";
import { livePushes } from "./live-push.js";

// A call on a phone: whose it rings on, that it says until when, and that what takes it back lands on the same notification.

const CALL: LiveRinging = { id: "c1", contact: "bob", by: "Bob", video: true, until: 5_000 };
const contact = (scope: ContactRow["scope"], name?: string): ContactRow => unstubbed<ContactRow>("contact", { scope, name, document: { name: "bobs-box" } as never });

const pushes = () => {
    const rang: { said: PushNotification; to: Audience | undefined }[] = [];
    const taken: PushNotification[] = [];
    const push = livePushes(() => ({
        notifyIfAway: async (said, to) => void rang.push({ said, to }) as never,
        withdraw: async (said) => void taken.push(said) as never,
    }));
    return { push, rang, taken };
};

test("it rings for whoever may use the contact, under the contact's own name", () => {
    const { push, rang } = pushes();
    push.rings(contact({ kind: "sandbox" }), CALL);
    push.rings(contact({ kind: "person", person: "max@acme.test" }, "Bob at work"), CALL);
    expect(rang.map((each) => each.to)).toEqual([OPERATORS, peopleAudience(["max@acme.test"])]);
    expect(rang.map((each) => each.said.body)).toEqual(["Video call from bobs-box", "Video call from Bob at work"]);
    expect(rang[0]?.said).toMatchObject({ title: "Bob", requireInteraction: true, call: { id: "c1", video: true, until: 5_000 } });
    expect(rang[0]?.said.url).toContain("call=c1");
});

test("once it stops, the same notification says how, without a sound", () => {
    const { push, rang, taken } = pushes();
    push.rings(contact({ kind: "sandbox" }), CALL);
    for (const how of ["answered", "missed", "declined"] as const) {
        push.quiet(CALL, how);
    }
    expect(taken.map((each) => each.body)).toEqual(["Answered", "Missed video call", "Declined"]);
    for (const each of taken) {
        expect(each).toMatchObject({ tag: rang[0]?.said.tag, silent: true });
        // Nothing left to answer.
        expect(each.call).toBeUndefined();
        expect(each.url).not.toContain("call=");
    }
});
