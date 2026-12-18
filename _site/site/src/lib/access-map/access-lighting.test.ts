import { accessMapScene as scene } from "@intentic/site-content/access-map";
import { accessLightings, listed, nodeIdsOf, nodeLit, principalLit, reachedBy } from "./access-lighting";

const lights = accessLightings(scene);
const principal = (id: string) => scene.principals.find((entry) => entry.id === id);

describe("a way in's lighting", () => {
    it("lights a writer's one area, the role homed there and only the keys her grant lists", () => {
        const ada = lights.get("who:ada");
        expect(ada?.nodes["area:support"]).toBe("edit");
        expect(ada?.nodes["area:storefront"]).toBeUndefined();
        expect(ada?.nodes["role:maya"]).toBe("use");
        expect(ada?.nodes["cap:stripe"]).toBeUndefined();
        expect(ada?.nodes.secrets).toBeUndefined();
        expect(nodeLit(ada, "area:support")).toBe("edit");
        expect(nodeLit(ada, "area:storefront")).toBe("off");
        expect(ada?.counts.services).toBe("2 of 5");
        expect(ada?.wires).toMatchObject({ "p:ada": "on", "c:people": "on", "g:services": "on" });
        expect(ada?.wires["g:machines"]).toBeUndefined();
    });

    it("marks the room a guest reaches only through a role, and dashes the groups it reaches that way", () => {
        const kai = lights.get("who:kai");
        expect(nodeLit(kai, "area:support")).toBe("through");
        expect(nodeLit(kai, "role:maya")).toBe("use");
        expect(principalLit(kai, "kai")).toBe("on");
        expect(principalLit(kai, "ada")).toBe("off");
        expect(kai?.wires["g:services"]).toBe("through");
    });

    it("leaves everything outside dark for a token that only reads", () => {
        const board = lights.get("who:status-board");
        expect(Object.keys(board?.wires ?? {}).filter((key) => key.startsWith("g:"))).toEqual([]);
        expect(nodeLit(board, "rest")).toBe("see");
    });
});

describe("a thing's lighting", () => {
    it("lights who reaches a connection, dashing those who reach it only as a role, and ties the role that carries it", () => {
        const stripe = lights.get("cap:stripe");
        expect(stripe?.principals).toEqual(["you", "kai", "nightly-ci", "helpdesk"]);
        expect(stripe?.wires).toMatchObject({
            "p:you": "on",
            "p:kai": "through",
            "p:helpdesk": "through",
            "c:sandboxes": "through",
            "g:services": "on",
        });
        expect(stripe?.nodes).toMatchObject({ "cap:stripe": "focus", "role:maya": "tie" });
        // The rows on the left say the same as the lines: direct, only as a role, or not at all.
        expect(["you", "kai", "ada"].map((id) => principalLit(stripe, id))).toEqual(["on", "through", "off"]);
    });

    it("leaves every card unmarked with nothing in focus", () => {
        expect(principalLit(undefined, "you")).toBe("");
        expect(nodeLit(undefined, "secrets")).toBe("");
    });

    it("ties an area to the roles homed in it", () => {
        expect(lights.get("area:storefront")?.nodes["role:owen"]).toBe("tie");
    });

    it("words who reaches it strongest first, as a sentence", () => {
        expect(reachedBy(scene, "area:support").map((row) => [row.label, listed(row.names)])).toEqual([
            ["Changes it", "You and Ada"],
            ["Only reads it", "nightly CI, status board and helpdesk"],
            ["Only as a role", "Kai"],
        ]);
    });

    it("has a lighting for every thing the drawing stands", () => {
        expect(nodeIdsOf(scene).filter((id) => !lights.has(id))).toEqual([]);
    });
});

// The sample is invented, but it must keep the rules the daemon enforces (the app's reachModel.ts).
describe("the sample keeps the daemon's rules", () => {
    it("lets only the owner and a writer change files by hand", () => {
        const editors = scene.principals.filter((entry) => Object.values(entry.reach).includes("edit")).map((entry) => entry.id);
        expect(editors).toEqual(["you", "ada"]);
    });

    it("gives a way in that acts as a role no connection that role does not carry", () => {
        for (const entry of scene.principals.filter((candidate) => candidate.actsAs !== undefined)) {
            const role = scene.roles.find((card) => card.id === entry.actsAs);
            const connections = nodeIdsOf(scene).filter((id) => id.startsWith("cap:") && entry.reach[id] !== undefined);
            expect(connections.filter((id) => !role?.allows.some((allowed) => allowed === id))).toEqual([]);
        }
    });

    it("reaches nothing outside the box for a way in that runs no turn", () => {
        const reader = principal("status-board");
        expect(nodeIdsOf(scene).filter((id) => reader?.reach[id] !== undefined && reader.reach[id] !== "see")).toEqual([]);
    });

    it("rests on a way in the drawing stands", () => {
        expect(lights.has(`who:${scene.start}`)).toBe(true);
    });

    it("homes every role in an area on the drawing", () => {
        expect(scene.roles.filter((role) => !scene.areas.some((area) => area.id === role.home))).toEqual([]);
    });
});
