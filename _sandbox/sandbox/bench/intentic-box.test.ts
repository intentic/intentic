import { boxCreateArgs } from "./intentic-box.js";

describe("boxCreateArgs", () => {
    const args = boxCreateArgs({ name: "harbor-intentic-x", image: "img", token: "t", volumePrefix: "harbor-intentic-x", network: "harbor-egress" });

    it("lets the daemon mount each turn's checkout at /work: SYS_ADMIN, and AppArmor's default profile off", () => {
        expect(args).toContain("--cap-add=SYS_ADMIN");
        expect(args.slice(args.indexOf("--security-opt"), args.indexOf("--security-opt") + 2)).toEqual(["--security-opt", "apparmor=unconfined"]);
    });

    it("keeps /work and /history on volumes of the box's own, and the image last", () => {
        expect(args).toContain("harbor-intentic-x-work:/work");
        expect(args).toContain("harbor-intentic-x-history:/history");
        expect(args.slice(0, 5)).toEqual(["create", "--name", "harbor-intentic-x", "--network", "harbor-egress"]);
        expect(args.at(-1)).toBe("img");
    });
});
