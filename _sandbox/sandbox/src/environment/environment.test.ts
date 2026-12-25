import { DEV_SANDBOX_IMAGE } from "@intentic/sandbox-contract/policy/overlay-lint";
import { testConfig } from "../env.config.testing.js";
import { listPacks } from "../image/packs.js";
import { proposalProblem } from "./environment.js";
import { containerFacts } from "./overlay.js";

const facts = (sandbox: Partial<(typeof testConfig)["sandbox"]>) => containerFacts({ ...testConfig.sandbox, ...sandbox });

// The Environment card offers a rebuild from source on a checkout-built base alone: on a published or rolled-back one it
// would be a dead button.
it.each([
    ["a checkout's build, with the checkout the runner recorded", { baseImage: DEV_SANDBOX_IMAGE, devRoot: "/home/ada/intentic" }, { base: DEV_SANDBOX_IMAGE, root: "/home/ada/intentic" }],
    // Its own tag is the overlay's; the base the runner stamped is what counts.
    ["an overlay on one, with no checkout recorded", { baseImage: DEV_SANDBOX_IMAGE, image: "intentic-sandbox-env-demo:335c0a435247" }, { base: DEV_SANDBOX_IMAGE }],
    ["a published base", { baseImage: "ghcr.io/intentic/sandbox:stable" }, undefined],
    ["a rollback pin, a local tag too", { baseImage: "intentic-sandbox-rollback-demo:f6e917ce9b90" }, undefined],
])("the local image of %s", (_what, sandbox, localImage) => {
    expect(facts(sandbox).localImage).toEqual(localImage);
});

it("a Compose sandbox names its credentials file, and a container Compose does not run names none", () => {
    expect(facts({ manager: "compose", composeCredentials: "intentic.env" })).toMatchObject({ manager: "compose", composeCredentials: "intentic.env" });
    expect(facts({ composeCredentials: "intentic.env" })).toEqual({});
});

// `environment propose <pack> --pack` sends a pack's own file through the checks every proposal is held to, so every pack
// the image ships has to pass them: #73 found five refused over the ARG lines that pin their versions. A pack that copies
// from the image's own build cannot ride a rebuild, and says so by name.
it("every pack the image ships can be proposed as it is, or is refused by name", async () => {
    const packs = await listPacks();
    expect(packs.map((pack) => pack.name)).toEqual(expect.arrayContaining(["privacy", "xwayland", "docker", "office"]));
    for (const pack of packs) {
        const problem = await proposalProblem(`${pack.content}\n`);
        expect([pack.name, problem]).toEqual([
            pack.name,
            pack.overlayable ? undefined : expect.stringContaining(`the ${pack.name} pack copies files from the image's own build`),
        ]);
    }
});
