import { accessMapScene as scene } from "@intentic/site-content/access-map";
import { accessLightings } from "./access-lighting";
import { computeStackedWires, computeWideWires, elbow, portsAlong, type MapWireLayout } from "./access-map-routing";

const lights = accessLightings(scene);

const sampleWideLayout: MapWireLayout = {
    box: { left: 260, top: 80, right: 620, bottom: 480 },
    clusters: [
        {
            key: "people",
            principals: [
                { id: "you", rect: { left: 0, top: 80, right: 190, bottom: 124 } },
                { id: "ada", rect: { left: 0, top: 132, right: 190, bottom: 176 } },
                { id: "kai", rect: { left: 0, top: 184, right: 190, bottom: 228 } },
            ],
        },
        {
            key: "programs",
            principals: [
                { id: "nightly-ci", rect: { left: 0, top: 264, right: 190, bottom: 308 } },
                { id: "status-board", rect: { left: 0, top: 316, right: 190, bottom: 360 } },
            ],
        },
        {
            key: "sandboxes",
            principals: [{ id: "helpdesk", rect: { left: 0, top: 396, right: 190, bottom: 440 } }],
        },
    ],
    groups: [
        {
            key: "services",
            rect: { left: 690, top: 80, right: 920, bottom: 260 },
            items: [
                { id: "cap:github", rect: { left: 696, top: 112, right: 914, bottom: 140 } },
                { id: "cap:stripe", rect: { left: 696, top: 144, right: 914, bottom: 172 } },
                { id: "cap:zendesk", rect: { left: 696, top: 176, right: 914, bottom: 204 } },
            ],
        },
        {
            key: "accounts",
            rect: { left: 690, top: 276, right: 920, bottom: 380 },
            items: [
                { id: "cap:gmail", rect: { left: 696, top: 308, right: 914, bottom: 336 } },
                { id: "cap:x", rect: { left: 696, top: 340, right: 914, bottom: 368 } },
            ],
        },
    ],
};

describe("access map local routing", () => {
    it("spreads sockets with minimum gap and keeps them inside corners", () => {
        expect(portsAlong([10, 12, 14], 0, 100, 20)).toEqual([20, 40, 60]);
        expect(portsAlong([95, 98], 0, 100, 20)).toEqual([60, 80]);
    });

    it("draws straight lines when level and rounded elbows when offset", () => {
        expect(elbow({ x: 10, y: 50 }, { x: 100, y: 50 }, 55)).toBe("M10 50 H100");
        const bent = elbow({ x: 10, y: 20 }, { x: 100, y: 80 }, 55);
        expect(bent).toContain("Q55 20");
        expect(bent).toContain("Q55 80");
    });

    it("routes direct vs delegated reach clearly for people and reverse resource lookups", () => {
        const kai = computeWideWires(sampleWideLayout, lights.get("who:kai"));
        expect(kai.edges.find((edge) => edge.key === "entry:kai")).toMatchObject({ state: "on", dashed: false });
        expect(kai.edges.find((edge) => edge.key === "reach:cap:stripe")).toMatchObject({ state: "on", dashed: true });
        expect(kai.edges.find((edge) => edge.key === "reach:cap:github")).toMatchObject({ state: "off" });
        // Lit lines sort last so they paint above dimmed ones.
        expect(kai.edges.at(-1)?.state).toBe("on");

        const stripe = computeWideWires(sampleWideLayout, lights.get("cap:stripe"));
        expect(stripe.edges.find((edge) => edge.key === "entry:you")).toMatchObject({ state: "on", dashed: false });
        expect(stripe.edges.find((edge) => edge.key === "entry:kai")).toMatchObject({ state: "on", dashed: true });
        expect(stripe.edges.find((edge) => edge.key === "entry:helpdesk")).toMatchObject({ state: "on", dashed: true });
        expect(stripe.edges.find((edge) => edge.key === "reach:cap:stripe")).toMatchObject({ state: "on", dashed: false });
        expect(stripe.sockets.find((socket) => socket.key === "door:sandboxes")?.state).toBe("on");
        expect(stripe.sockets.find((socket) => socket.key === "port:accounts")?.state).toBe("off");
    });

    it("draws stacked vertical trunks that preserve direct vs delegated line style", () => {
        const stackedLayout: MapWireLayout = {
            box: { left: 0, top: 220, right: 320, bottom: 520 },
            clusters: [{ key: "people", principals: [{ id: "kai", rect: { left: 0, top: 40, right: 320, bottom: 180 } }] }],
            groups: [{ key: "services", rect: { left: 0, top: 560, right: 320, bottom: 720 }, items: [{ id: "cap:stripe", rect: { left: 8, top: 600, right: 312, bottom: 632 } }] }],
        };
        const kai = computeStackedWires(stackedLayout, lights.get("who:kai"));
        expect(kai.edges.find((edge) => edge.key === "trunk:in")).toMatchObject({ state: "on", dashed: false });
        expect(kai.edges.find((edge) => edge.key === "trunk:out")).toMatchObject({ state: "on", dashed: true });

        const board = computeStackedWires(stackedLayout, lights.get("who:status-board"));
        expect(board.edges.find((edge) => edge.key === "trunk:out")?.state).toBe("off");
    });
});
