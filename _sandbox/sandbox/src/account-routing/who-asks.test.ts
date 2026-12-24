import { turnProof } from "../seams/workload-stamp.js";
import { type RouteCallerDeps, routeCallerFrom } from "./who-asks.js";

// Who a send to another sandbox comes from: a conversation only with its turn proof, and the one person it acts for.

const deps = (people: Readonly<Record<string, readonly string[]>>, mayHandOn = true): RouteCallerDeps => ({
    peopleOf: (id) => people[id] ?? [],
    ownerEmail: async () => "Owner@Acme.test",
    mayHandOn: () => mayHandOn,
});

test.each([
    ["one person routes as them", ["ada@acme.test"], { people: ["ada@acme.test"], person: "ada@acme.test" }],
    ["nobody routes as the owner", [], { people: ["owner@acme.test"], person: "owner@acme.test" }],
    ["several people names none of them", ["bo@acme.test", "ada@acme.test"], { people: ["bo@acme.test", "ada@acme.test"] }],
])("a proven conversation acting for %s", async (_name, people, expected) => {
    expect(await routeCallerFrom(deps({ child: people }), "child", turnProof("child"))).toEqual({ conversationId: "child", ...expected });
});

test("a name without its proof, or with another conversation's, is nobody: never the owner", async () => {
    const all = deps({ "brave-fox": ["ada@acme.test"] });
    expect(await routeCallerFrom(all, "brave-fox", undefined)).toEqual({ people: [] });
    expect(await routeCallerFrom(all, "brave-fox", turnProof("other"))).toEqual({ people: [] });
    expect(await routeCallerFrom(all, undefined, undefined)).toEqual({ people: [] });
});

test("a turn that may not hand work on is refused, whoever it acts for", async () => {
    expect(await routeCallerFrom(deps({ x: ["ada@acme.test"] }, false), "x", turnProof("x"))).toMatchObject({ refused: expect.stringContaining("may not send") });
});
