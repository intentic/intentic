import { hasOfficialBase, invalidExtensionFragment, lintOverlay, overlayBase, rewriteOverlayBase } from "../overlay-lint.js";

test("a fragment holds RUN and ENV alone, comments and continued lines included", () => {
    expect(invalidExtensionFragment(`# the client\n\nRUN set -eux; \\\n    apt-get install -y whisper\nENV PGCLIENT=1\n`)).toBeUndefined();
    // The daemon owns the base pin.
    expect(invalidExtensionFragment(`FROM ubuntu:24.04\nRUN echo hi`)).toBe(`FROM ubuntu:24.04`);
    expect(invalidExtensionFragment(`RUN echo ok\nCOPY x /x`)).toBe(`COPY x /x`);
    expect(invalidExtensionFragment(`USER root`)).toBe(`USER root`);
});

// The image's own packs pin versions this way (image-packs/privacy.Dockerfile, docker.Dockerfile); #73 found them refused.
test("accepts an ARG that carries its value, and refuses a bare one a builder's argument could fill", () => {
    expect(invalidExtensionFragment(`ARG DOCKER_VERSION=29.10.1\nRUN echo "$DOCKER_VERSION"\n`)).toBeUndefined();
    expect(invalidExtensionFragment(`ARG TOKEN\nRUN echo "$TOKEN"\n`)).toBe(`ARG TOKEN`);
    expect(invalidExtensionFragment(`ARG =x\n`)).toBe(`ARG =x`);
    expect(lintOverlay(`FROM ghcr.io/intentic/sandbox:stable\nARG PRIVACY_NER_REVISION=26cc98018d73\nRUN true\n`)).toBeUndefined();
    expect(lintOverlay(`FROM ghcr.io/intentic/sandbox:stable\nARG SECRET\n`)).toBe(`ARG SECRET`);
});

test("rejects a privileged runtime directive, even hidden in a comment or a continued body", () => {
    expect(invalidExtensionFragment(`# intentic:runtime --privileged`)).toBe(`# intentic:runtime --privileged`);
    expect(invalidExtensionFragment(`RUN true \\\n    # intentic:runtime --cap-add=NET_ADMIN`)).toBe(`    # intentic:runtime --cap-add=NET_ADMIN`);
});

test("hasOfficialBase pins the first instruction to the official sandbox image", () => {
    expect(hasOfficialBase("FROM ghcr.io/intentic/sandbox:stable\nRUN true\n")).toBe(true);
    expect(hasOfficialBase("# comment\n\nFROM ghcr.io/intentic/sandbox:1.52.0\nRUN true\n")).toBe(true);
    expect(hasOfficialBase("FROM alpine:latest\n")).toBe(false);
    expect(hasOfficialBase("FROM ghcr.io/intentic/sandbox:\n")).toBe(false);
    // Only the first instruction's FROM is read.
    expect(hasOfficialBase("RUN true\nFROM ghcr.io/intentic/sandbox:stable\n")).toBe(false);
    expect(hasOfficialBase("FROM intentic-sandbox:dev\n")).toBe(false);
    expect(hasOfficialBase("")).toBe(false);
});

const COMPOSED =
    `# Composed by the intentic sandbox daemon: do not edit by hand.\n\n` +
    `FROM ghcr.io/intentic/sandbox:stable\n\n` +
    `# docker capability: this directive grants dockerd the privileges it needs\n` +
    `# intentic:runtime --privileged\n\n` +
    `# ---- custom (owner-approved) ----\n` +
    `RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \\\n` +
    `    apt-get update && apt-get install -y --no-install-recommends gnucobol\n` +
    `ENV COBOL=1\n`;

test("lintOverlay accepts a composed overlay: official FROM, runtime directive comments, RUN/ENV", () => {
    expect(lintOverlay(COMPOSED)).toBeUndefined();
});

test("lintOverlay names the line that breaks the grammar", () => {
    expect(lintOverlay(`FROM alpine:3.20\nRUN true\n`)).toBe(`FROM alpine:3.20`);
    expect(lintOverlay(`RUN true\nFROM ghcr.io/intentic/sandbox:stable\n`)).toBe(`RUN true`);
    expect(lintOverlay(`FROM ghcr.io/intentic/sandbox:stable\nCOPY . /work\n`)).toBe(`COPY . /work`);
    expect(lintOverlay(`FROM ghcr.io/intentic/sandbox:stable\nRUN true\nFROM ghcr.io/intentic/sandbox:beta\n`)).toBe(
        `FROM ghcr.io/intentic/sandbox:beta`,
    );
    expect(lintOverlay(`FROM ghcr.io/intentic/sandbox:stable\nUSER nobody\n`)).toBe(`USER nobody`);
});

test("lintOverlay refuses an overlay with nothing to build", () => {
    expect(lintOverlay(``)).toBe(``);
    expect(lintOverlay(`# only a comment\n`)).toBe(``);
});

test("rewriteOverlayBase changes the first FROM and nothing else", () => {
    const rewritten = rewriteOverlayBase(COMPOSED, `ghcr.io/intentic/sandbox:1.53.0`);
    expect(overlayBase(rewritten)).toBe(`ghcr.io/intentic/sandbox:1.53.0`);
    expect(rewritten.replace(`FROM ghcr.io/intentic/sandbox:1.53.0`, `FROM ghcr.io/intentic/sandbox:stable`)).toBe(COMPOSED);
});

test("rewriteOverlayBase leaves content alone when the first instruction is not a FROM", () => {
    expect(rewriteOverlayBase(`RUN true\n`, `ghcr.io/intentic/sandbox:stable`)).toBe(`RUN true\n`);
    expect(rewriteOverlayBase(``, `ghcr.io/intentic/sandbox:stable`)).toBe(``);
});
