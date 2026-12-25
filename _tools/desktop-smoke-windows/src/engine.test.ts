import { engineDockerOf, engineStatusOf, isolatedEnv, moveLines } from "./engine.js";

test(`the status is the last JSON line ic printed`, () => {
    const status = { engine: `intentic`, installed: true, running: true, active: false, held: false, network: `isolated`, pipe: `npipe:////./pipe/x` };
    expect(engineStatusOf(`Starting the intentic engine…\r\n${JSON.stringify({ ...status, canMove: true })}\r\n`)).toEqual(status);
    expect([`no json here`, `{"installed":true}`, `{half`].map(engineStatusOf)).toEqual([undefined, undefined, undefined]);
});

test(`only intentic-move lines are read, each as the JSON it carries`, () => {
    const said = `intentic-move: {"step":"begin"}\r\nintentic: recreating the sandbox…\r\nintentic-move: not json\r\nintentic-move: {"step":"done"}`;
    expect(moveLines(said)).toEqual([{ step: `begin` }, { step: `done` }]);
});

// Anything of this runner's own left in ic's environment would have the tier work on its real engine and sandboxes.
test(`ic runs with a home, a disk and a distro of the tier's own, and no sign-in start`, () => {
    expect(isolatedEnv(`C:\\t`, `C:\\a\\engine.tar.gz`)).toMatchObject({
        USERPROFILE: `C:\\t\\home`,
        INTENTIC_HOME: `C:\\t\\home\\.intentic`,
        LOCALAPPDATA: `C:\\t\\localappdata`,
        IC_ENGINE_DISTRO: `intentic-engine-ci`,
        IC_ENGINE_AUTOSTART: `0`,
    });
});

test(`the tier's docker reaches the engine through the record's CLI and TLS`, () => {
    expect(engineDockerOf(JSON.stringify({ host: `tcp://127.0.0.1:2378`, certPath: `C:\\h\\tls`, bin: `C:\\h\\bin` }))).toEqual({
        docker: `C:\\h\\bin\\docker.exe`,
        env: { DOCKER_HOST: `tcp://127.0.0.1:2378`, DOCKER_TLS_VERIFY: `1`, DOCKER_CERT_PATH: `C:\\h\\tls` },
    });
    expect([`{}`, `nope`].map(engineDockerOf)).toEqual([undefined, undefined]);
});
