// What the Environment card is allowed to offer follows from the base this container was built on, and nothing else:
// a checkout-built base gets the rebuild-from-source offer, every published or pinned one must not (an update is that
// sandbox's update, and offering a rebuild from a checkout it has none of would be a dead button).
import { DEV_SANDBOX_IMAGE } from "@intentic/sandbox-contract/policy/overlay-lint";
import { containerFacts } from "./overlay.js";
import { listPacks } from "../image/packs.js";
import { draftProblem, proposalProblem } from "./environment.js";
import { testConfig } from "../env.config.testing.js";

const facts = (sandbox: Partial<(typeof testConfig)["sandbox"]>) => containerFacts({ ...testConfig.sandbox, ...sandbox });

it("reports the dogfood base, with the checkout the runner recorded", () => {
    expect(facts({ baseImage: DEV_SANDBOX_IMAGE, devRoot: "/home/ada/intentic" }).localImage).toEqual({
        base: DEV_SANDBOX_IMAGE,
        root: "/home/ada/intentic",
    });
});

// The shape this very sandbox was in: connected with a dev image, so no checkout ever reached its env. The card still
// says what it runs; only the path to rebuild it is missing, and the UI asks for it in words rather than guessing.
it("reports the dogfood base with no checkout when none was recorded", () => {
    expect(facts({ baseImage: DEV_SANDBOX_IMAGE }).localImage).toEqual({ base: DEV_SANDBOX_IMAGE });
});

it("says nothing about a local image on a published base", () => {
    expect(facts({ baseImage: "ghcr.io/intentic/sandbox:stable" }).localImage).toBeUndefined();
});

// A rollback pin is a local tag too, and a rolled-back sandbox rejoins its channel by updating: offering it a rebuild
// from a checkout would point at one it hasn't got.
it("says nothing about a local image on a rollback pin", () => {
    expect(facts({ baseImage: "intentic-sandbox-rollback-demo:f6e917ce9b90" }).localImage).toBeUndefined();
});

// An overlay container's own tag is not a base; `baseImage` is what the runner stamped, and it wins.
it("reads the base the runner stamped, not the overlay tag the container runs", () => {
    expect(facts({ baseImage: DEV_SANDBOX_IMAGE, image: "intentic-sandbox-env-demo:335c0a435247" }).localImage).toEqual({ base: DEV_SANDBOX_IMAGE });
});

// The update card reads this to offer `docker compose pull && up` instead of an `ic` swap that would fight Compose.
it("says Compose runs the container when its file said so, and nothing otherwise", () => {
    expect(facts({ manager: "compose" }).manager).toBe("compose");
    expect(facts({}).manager).toBeUndefined();
});

// The rebuild card renders the file the way the folder keeps its credentials: intentic.env, or a `.env` from before.
it("names the credentials file a Compose sandbox's file reads, and none for a container Compose does not run", () => {
    expect(facts({ manager: "compose", composeCredentials: "intentic.env" }).composeCredentials).toBe("intentic.env");
    expect(facts({ manager: "compose" }).composeCredentials).toBeUndefined();
    expect(facts({ composeCredentials: "intentic.env" }).composeCredentials).toBeUndefined();
});

it("passes the overlay hash and container name through as the card's own anchors", () => {
    expect(facts({ environmentHash: "abc", name: "intentic-sandbox-demo" })).toEqual({ appliedHash: "abc", container: "intentic-sandbox-demo" });
});

// `environment propose <pack> --pack` sends a pack's own file through the checks every proposal is held to, so every pack
// the image ships has to pass them: #73 found privacy (and xwayland, docker, llamacpp, browser) refused over the ARG lines
// that pin their versions. A pack that copies from the image's own build cannot ride a rebuild, and says so by name.

const packs = await listPacks();

it("ships packs to check", () => {
    expect(packs.map((pack) => pack.name)).toEqual(expect.arrayContaining(["privacy", "xwayland", "docker", "office"]));
});

it.each(packs.filter((pack) => pack.overlayable).map((pack) => [pack.name, pack.content] as const))("the %s pack can be proposed as it ships", async (_name, content) => {
    expect(await proposalProblem(`${content}\n`)).toBeUndefined();
});

it.each(packs.filter((pack) => !pack.overlayable).map((pack) => [pack.name, pack.content] as const))(
    "the %s pack, which copies from the image build, is refused by name",
    async (name, content) => {
        expect(await proposalProblem(content)).toContain(`the ${name} pack copies files from the image's own build`);
    },
);

it("holds an agent's own steps to RUN, ENV and a valued ARG", () => {
    expect(draftProblem(`ARG TOOL_VERSION=1.2.3\nRUN echo "$TOOL_VERSION"\n`)).toBeUndefined();
    expect(draftProblem(`ARG TOKEN\nRUN echo "$TOKEN"\n`)).toContain(`"ARG TOKEN" is none of them`);
    expect(draftProblem(`COPY x /x\n`)).toContain(`"COPY x /x" is none of them`);
    expect(draftProblem(`FROM debian\n`)).toContain("may not contain FROM");
});
