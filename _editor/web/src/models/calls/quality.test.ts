import { beginningAt, cameraPlan, healthOf, orderCodecs, orderVoice, screenPlan, startKbps } from "./quality";

// What goes out to whom, by value: no picture larger than it is drawn, none that nobody draws, and less to each the more
// there are.

const codec = (mimeType: string, sdpFmtpLine?: string) => ({ mimeType, sdpFmtpLine, clockRate: 90_000 });
const names = (codecs: readonly { mimeType: string }[]) => codecs.map((each) => each.mimeType.slice(6));
const ALL = [`video/VP8`, `video/rtx`, `video/VP9`, `video/H264`, `video/AV1`, `video/red`, `video/ulpfec`].map((name) => codec(name));

test(`a camera goes out no larger than it is drawn, and not at all to whoever draws none`, () => {
    expect(cameraPlan(0, 1).active).toBe(false);
    expect(cameraPlan(1080, 1)).toMatchObject({ active: true, height: 720, kbps: 1_700 });
    expect(cameraPlan(400, 1)).toMatchObject({ height: 540, kbps: 1_000 });
    expect(cameraPlan(120, 1)).toMatchObject({ height: 180, kbps: 200 });
});

test(`the more people, the less each is sent, and the whole of it stays an ordinary uplink`, () => {
    const heights = [1, 3, 5, 7].map((peers) => cameraPlan(720, peers).height);
    expect(heights).toEqual([720, 540, 360, 270]);
    for (let peers = 1; peers <= 7; peers += 1) {
        expect(cameraPlan(720, peers).kbps * peers).toBeLessThanOrEqual(2_500);
    }
});

test(`the camera's line alone, and each of its pictures' codecs, begins at more than a browser would guess`, () => {
    const sdp = [`v=0`, `m=audio 9 UDP 111`, `a=rtpmap:111 opus/48000/2`, `a=fmtp:111 minptime=10`, `m=video 9 UDP 96 97 98`, `a=rtpmap:96 VP8/90000`, `a=rtpmap:97 rtx/90000`, `a=fmtp:97 apt=96`, `a=rtpmap:98 VP9/90000`, `a=fmtp:98 profile-id=0`, `m=video 9 UDP 96`, `a=rtpmap:96 VP8/90000`, ``].join(`\r\n`);
    const said = beginningAt(sdp, 600).split(`\r\n`);
    expect(said.filter((line) => line.includes(`x-google-start-bitrate=600`))).toEqual([`a=fmtp:96 x-google-start-bitrate=600`, `a=fmtp:98 profile-id=0;x-google-start-bitrate=600`]);
    expect(said.filter((line) => !line.startsWith(`a=fmtp:96`)).map((line) => line.replace(`;x-google-start-bitrate=600`, ``)).join(`\r\n`)).toBe(sdp);
    expect(beginningAt(`v=0\r\n`, 600)).toBe(`v=0\r\n`);
    expect([startKbps(1), startKbps(7)]).toEqual([600, 357]);
});

test(`a shared screen keeps its lines and gives up pictures a second`, () => {
    expect(screenPlan(200, 1, 1440)).toEqual({ active: true, height: 1440, kbps: 2_500, fps: 15 });
    expect(screenPlan(200, 7, 1440)).toMatchObject({ height: 1440, fps: 8, kbps: 714 });
    expect(screenPlan(0, 1, 1440).active).toBe(false);
});

test(`what the machine has a chip for comes first, then what is cheap without one, and repairs last`, () => {
    expect(names(orderCodecs(ALL, `camera`, new Set()))).toEqual([`VP8`, `VP9`, `H264`, `AV1`, `rtx`, `red`, `ulpfec`]);
    expect(names(orderCodecs(ALL, `camera`, new Set([`video/h264`])))).toEqual([`H264`, `VP8`, `VP9`, `AV1`, `rtx`, `red`, `ulpfec`]);
    expect(names(orderCodecs(ALL, `screen`, new Set([`video/h264`]))).slice(0, 2)).toEqual([`AV1`, `VP9`]);
});

test(`of H.264's shapes the one everybody speaks comes first`, () => {
    const shapes = [codec(`video/H264`, `packetization-mode=0;profile-level-id=42001f`), codec(`video/H264`, `packetization-mode=1;profile-level-id=42001f`)];
    expect(orderCodecs(shapes, `camera`, new Set())[0]?.sdpFmtpLine).toContain(`packetization-mode=1`);
});

test(`a voice is sent twice over only while few talk`, () => {
    const voices = [codec(`audio/opus`), codec(`audio/red`), codec(`audio/G722`)];
    expect(names(orderVoice(voices, true))).toEqual([`red`, `opus`, `G722`]);
    expect(names(orderVoice(voices, false))).toEqual([`opus`, `red`, `G722`]);
});

test(`a call is called poor when people would start talking over each other`, () => {
    expect(healthOf({ rtt: 40, loss: 0, jitter: 4 })).toBe(`good`);
    expect(healthOf({ rtt: undefined, loss: 0.05, jitter: 4 })).toBe(`fair`);
    expect(healthOf({ rtt: 700, loss: 0, jitter: 4 })).toBe(`poor`);
});
