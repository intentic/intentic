import { memberRefusal } from "@intentic/sandbox-contract/protocol/member-reach";
import { PhoneRulesConfigSchema, type PhoneRulesState } from "@intentic/sandbox-contract/schemas/phone-rules";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import { unstubbed } from "@intentic/testing";
import { call } from "@orpc/server";
import { contextAs, type OrpcContext } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { PhoneRulesRefused } from "./phone-refusal.js";
import type { PhoneReader, PhoneRules } from "./phone-rules.js";
import { createPhoneRulesRoutes } from "./phone-rules.routes.js";
import { personActor } from "../../auth/actor.js";

// The rules' door: the person who carries the phone is often a guest here, so they get as far as reading their own phone
// and asking for time on it, and everything that changes what holds them is a manager's.

const as = (email: string, tier: MemberTier): OrpcContext =>
    contextAs(personActor({ email, tier, methods: ["google"] }), { headers: new Headers(), method: "POST", url: "/phone-rules" });
const PAT = as("pat@example.com", "maintainer");
const SAM = as("sam@example.com", "guest");

const STATE: PhoneRulesState = {
    phone: "pixel",
    config: PhoneRulesConfigSchema.parse({ user: "sam@example.com" }),
    organisation: [],
    exceptions: [],
    closures: [],
    asks: [],
    revision: 1,
    givenToday: 0,
    manages: false,
};

const routesOver = () => {
    const saved: unknown[][] = [];
    const timed: unknown[] = [];
    const seen = (id: string, reader: PhoneReader): PhoneRulesState => {
        if (id !== "pixel" || (!reader.manages && reader.email !== "sam@example.com")) {
            throw new PhoneRulesRefused("missing", `No phone here is called "${id}".`);
        }
        return { ...STATE, manages: reader.manages };
    };
    const routes = createPhoneRulesRoutes({
        auth: unstubbed<NonNullable<Services["auth"]>>("auth", {}),
        ownerEmail: async () => "owner@example.com",
        phoneRules: unstubbed<PhoneRules>("phoneRules", {
            get: async (id, reader) => seen(id, reader),
            save: async (...args) => {
                saved.push(args);
                if (args[3] === 0) {
                    throw new PhoneRulesRefused("stale", "Somebody changed this phone's rules since you opened them.");
                }
                return STATE;
            },
            time: async (id, ask, by) => {
                timed.push({ id, ask, by });
                return { outcome: by.manages ? "given" : "asked" };
            },
        }),
    });
    return { routes, saved, timed };
};

test("a guest is let as far as their own phone, and nobody but a manager past it", () => {
    for (const [method, path] of [["GET", "/phone-rules"], ["GET", "/phone-rules/pixel"], ["GET", "/phone-rules/pixel/signals"], ["POST", "/phone-rules/pixel/time"]] as const) {
        expect(memberRefusal({ tier: "guest" }, method, path), path).toBeUndefined();
    }
    for (const [method, path] of [
        ["PUT", "/phone-rules/pixel"],
        ["POST", "/phone-rules/pixel/asks/a1"],
        ["DELETE", "/phone-rules/pixel/time/x1"],
        ["POST", "/phone-rules/pixel/closures"],
        ["DELETE", "/phone-rules/pixel/closures/c1"],
        ["POST", "/phone-rules/pixel/recovery"],
    ] as const) {
        expect(memberRefusal({ tier: "writer" }, method, path)?.floor, path).toBe("maintainer");
        expect(memberRefusal({ tier: "maintainer" }, method, path), path).toBeUndefined();
    }
});

test("who asks is read off the request: a manager's own is given as theirs, a guest's waits under their address", async () => {
    const { routes, timed } = routesOver();
    expect(await call(routes.time, { id: "pixel", rule: "feed", minutes: 5 }, { context: PAT })).toEqual({ outcome: "given" });
    expect(await call(routes.time, { id: "pixel", rule: "feed", minutes: 5 }, { context: SAM })).toEqual({ outcome: "asked" });
    expect(timed).toMatchObject([{ by: { manages: true, who: "pat@example.com" } }, { by: { manages: false, who: "sam@example.com" } }]);
});

test("somebody else's phone is no phone, so nothing is asked for on it", async () => {
    const { routes, timed } = routesOver();
    await expect(call(routes.get, { id: "pixel" }, { context: as("lee@example.com", "writer") })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(call(routes.time, { id: "pixel", rule: "feed", minutes: 5 }, { context: as("lee@example.com", "guest") })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(timed).toEqual([]);
});

test("a save goes by the name of whoever made it, and one over a newer edit is a conflict", async () => {
    const { routes, saved } = routesOver();
    const config = PhoneRulesConfigSchema.parse({ managed: true });
    await call(routes.save, { id: "pixel", ...config, revision: 4 }, { context: PAT });
    expect(saved).toEqual([["pixel", config, "pat@example.com", 4]]);
    await expect(call(routes.save, { id: "pixel", ...config, revision: 0 }, { context: PAT })).rejects.toMatchObject({ code: "CONFLICT" });
});
