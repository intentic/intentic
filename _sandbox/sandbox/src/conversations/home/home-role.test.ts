import { homeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { TurnSpeaker } from "@intentic/sandbox-contract/schemas/speaker";
import { unstubbed } from "@intentic/testing";
import type { Caller, Member } from "../../auth/auth.js";
import type { Services } from "../../composition.js";
import { givenRole, stopRefusal } from "./home-role.js";
import { OWNER_REACH } from "../../auth/actor.js";

// An assistant whose role somebody gave it: which role it wears, and what its person may stop.

const roster = (members: readonly Member[]): Pick<Services, "members"> => ({
    members: unstubbed<Services["members"]>("members", { list: async () => [...members] }),
});

describe("givenRole", () => {
    const services = roster([
        { email: "Bo@example.com", tier: "guest", agents: "home", assistants: ["guide"] },
        { email: "cy@example.com", tier: "guest", agents: "home" },
        { email: "di@example.com", tier: "guest", agents: "chat", areas: ["support/"], assistants: ["guide"] },
    ]);

    test("the role on its person's row, for their home alone", async () => {
        expect(await givenRole(services, homeConversationId("bo@example.com"))).toBe("guide");
        expect(await givenRole(services, "swift-otter-k9m2")).toBeUndefined();
        expect(await givenRole(services, undefined)).toBeUndefined();
    });

    test("none for a home of one's own, a person who only chats, or a home nobody on the roster has", async () => {
        expect(await givenRole(services, homeConversationId("cy@example.com"))).toBeUndefined();
        expect(await givenRole(services, homeConversationId("di@example.com"))).toBeUndefined();
        expect(await givenRole(services, homeConversationId("gone@example.com"))).toBeUndefined();
    });
});

describe("stopRefusal", () => {
    const guided: Caller = { email: "bo@example.com", tier: "guest", agents: "home", assistants: ["guide"] };
    const own: Caller = { email: "cy@example.com", tier: "guest", agents: "home" };
    const byPerson = (email: string, name?: string): TurnSpeaker => ({ kind: "person", email, ...(name === undefined ? {} : { name }) });
    const bySandbox: TurnSpeaker = { kind: "sandbox", source: "automation:phone" };

    test("a guest stops what they asked for, and not what somebody else did", () => {
        expect(stopRefusal(guided, byPerson("Bo@Example.com"))).toBeUndefined();
        expect(stopRefusal(own, byPerson("cy@example.com"))).toBeUndefined();
        expect(stopRefusal(guided, byPerson("ada@example.com", "Ada"))).toMatch(/^Ada asked for this/);
        expect(stopRefusal(own, byPerson("ada@example.com"))).toMatch(/^ada@example.com asked for this/);
    });

    test("what nobody typed is theirs to stop in an assistant of their own, not in one set up for them", () => {
        expect(stopRefusal(own, bySandbox)).toBeUndefined();
        expect(stopRefusal(guided, bySandbox)).toMatch(/whoever set it up/);
        expect(stopRefusal(guided, undefined)).toMatch(/whoever set it up/);
    });

    test("anyone with more than a guest's access works the board as before", () => {
        expect(stopRefusal({ email: "eve@example.com", tier: "collaborator" }, byPerson("ada@example.com"))).toBeUndefined();
        expect(stopRefusal(OWNER_REACH, bySandbox)).toBeUndefined();
    });
});
