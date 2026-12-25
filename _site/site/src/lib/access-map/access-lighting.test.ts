import { accessMapScene as scene } from "@intentic/site-content/access-map";
import { accessLightings, nodeIdsOf, nodeLit, principalLit } from "./access-lighting";

const lights = accessLightings(scene);

it("lights what a way in reaches itself, what it reaches only through a role, and nothing else", () => {
    const [ada, kai, board] = ["who:ada", "who:kai", "who:status-board"].map((id) => lights.get(id));
    expect(["area:support", "area:storefront", "role:maya", "cap:stripe"].map((id) => nodeLit(ada, id))).toEqual(["edit", "off", "use", "off"]);
    expect([nodeLit(kai, "area:support"), kai?.wires["g:services"]]).toEqual(["through", "through"]);
    expect(Object.keys(board?.wires ?? {}).filter((key) => key.startsWith("g:"))).toEqual([]);
});

it("lights who reaches a thing, telling those who reach it only as a role apart", () => {
    const stripe = lights.get("cap:stripe");
    expect(["you", "kai", "ada"].map((id) => principalLit(stripe, id))).toEqual(["on", "through", "off"]);
    expect(stripe?.nodes).toMatchObject({ "cap:stripe": "focus", "role:maya": "tie" });
    expect(nodeIdsOf(scene).filter((id) => !lights.has(id))).toEqual([]);
});

// The sample is invented, but it must keep the rules the daemon enforces (the app's reachModel.ts).
it("shows no way in more than the daemon would give it", () => {
    const editors = scene.principals.filter((entry) => Object.values(entry.reach).includes("edit")).map((entry) => entry.id);
    expect(editors).toEqual(["you", "ada"]);
    for (const entry of scene.principals.filter((candidate) => candidate.actsAs !== undefined)) {
        const carried: readonly string[] = scene.roles.find((card) => card.id === entry.actsAs)?.allows ?? [];
        expect(nodeIdsOf(scene).filter((id) => id.startsWith("cap:") && entry.reach[id] !== undefined && !carried.includes(id))).toEqual([]);
    }
});
