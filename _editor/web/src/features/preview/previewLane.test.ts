import { loopbackPreviewUrl } from "./previewLane";

const PORT = `https://port-a1b2c3d4e5f6-abcdef012345.sbx.example.test/editor?s=t`;
const LANE = `http://127.0.0.1:30559`;

it.each<[string, string, string | undefined, boolean, string | undefined]>([
    [`keeps the label, path and query on the lane's port`, PORT, LANE, true, `http://port-a1b2c3d4e5f6-abcdef012345.localhost:30559/editor?s=t`],
    [`fills in the scheme's default port`, `https://preview-web-abcdef012345.sbx.example.test/`, `https://abcdef012345.local.example.test`, true, `http://preview-web-abcdef012345.localhost:443/`],
    [`answers nothing off the loopback lane`, PORT, LANE, false, undefined],
    [`answers nothing without a lane`, PORT, undefined, true, undefined],
    [`leaves the sandbox's own address alone`, `https://sandbox-abcdef012345.sbx.example.test/health`, LANE, true, undefined],
    [`answers nothing for no address`, `not a url`, LANE, true, undefined],
])(`%s`, (_what, url, lane, usingLocal, twin) => {
    expect(loopbackPreviewUrl(url, lane, usingLocal)).toBe(twin);
});
