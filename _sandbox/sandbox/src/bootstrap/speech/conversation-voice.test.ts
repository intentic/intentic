import { homeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import { voicesFor } from "./conversation-voice.js";

// Said back in the voice of whoever was called: the role the conversation wears, else the one that answers for it.

const HEART = "kokoro/af_heart";
const MICHAEL = "kokoro/am_michael";
const GOSIA = "piper/pl_PL-gosia-medium";

const TENI: Role = { id: "teni", capabilities: [], wakeWord: "Teni", voices: { en: HEART, pl: GOSIA } };
const MAX: Role = { id: "max", capabilities: [], wakeWord: "Max", voices: { en: MICHAEL } };
const QUIET: Role = { id: "quiet", capabilities: [], voices: { en: MICHAEL } };

const services = (roles: readonly Role[], worn?: string): Services =>
    unstubbed<Services>("services", {
        roles: unstubbed<Services["roles"]>("roles", { list: async () => [...roles] }),
        members: unstubbed<Services["members"]>("members", {
            list: async () => [{ email: "ann@example.com", agents: "home", assistants: ["max"] }] as never,
        }),
        agents: unstubbed<Services["agents"]>("agents", {
            entry: () => (worn === undefined ? undefined : ({ identity: { actsAs: worn }, profile: {} } as never)),
        }),
    });

test("a chat speaks in its own role's voice", async () => {
    expect(await voicesFor(services([TENI, MAX], "max"), "chat")).toEqual({ en: MICHAEL });
});

test("a chat no role was picked for speaks in the first named role's", async () => {
    expect(await voicesFor(services([MAX, TENI]), "chat")).toEqual({ en: MICHAEL });
});

test("a role with a voice and no name keeps its own, and leaves the other languages to the one that answers for it", async () => {
    expect(await voicesFor(services([TENI, QUIET], "quiet"), "chat")).toEqual({ en: MICHAEL, pl: GOSIA });
});

test("where no role was given a voice, there is nothing over the sandbox's own", async () => {
    expect(await voicesFor(services([{ id: "teni", capabilities: [], wakeWord: "Teni" }]), "chat")).toBeUndefined();
});

test("a guided assistant speaks as the role its person was given", async () => {
    expect(await voicesFor(services([TENI, MAX]), homeConversationId("ann@example.com"))).toEqual({ en: MICHAEL });
});
