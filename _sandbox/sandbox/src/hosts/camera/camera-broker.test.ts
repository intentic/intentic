import { waitFor } from "@intentic/testing/bun";
import { CameraRefused } from "./camera-broker.js";
import { BACKOFF_MS } from "./camera-stream.js";
import { brokerHarness, FOCUS, frameAt, helloOf, readUntil, tickAt, ZOOM } from "./camera-broker.testing.js";
import { VECTOR_WALL_MS } from "./device-camera-frames.testing.js";

// The broker over a scripted remoted: one device stream per camera and size whatever the readers, the newest frame to
// each, the stream closed with its last reader, a drop reopened with a gap, the switch going off ending everyone in the
// owner's words, a snapshot off a running stream, and every refusal said before anything opens.

const frameSeqs = (items: readonly { readonly type: string; readonly seq?: number }[]): number[] => items.flatMap((item) => (item.type === "frame" && item.seq !== undefined ? [item.seq] : []));

test("two readers of one camera share one device stream, each reads its frames, and the last to close closes it", async () => {
    const { broker, remoted, audit, holds } = brokerHarness();
    const first = await broker.open("rog:default", { by: { conversationId: "keen-otter-a1b2", label: "a test" } });
    const second = await broker.open("rog:default", { by: { label: "host-camera in a terminal" } });
    const stream = await remoted.openedCount(1);
    stream.push(helloOf(), frameAt(1));
    expect((await readUntil(first.next, (item) => item.type === "frame"))[0]).toEqual({ type: "start", label: "ASUS FHD webcam", width: 1280, height: 720, fps: 30 });
    expect(frameSeqs(await readUntil(second.next, (item) => item.type === "frame"))).toEqual([1]);
    expect(remoted.opened).toHaveLength(1);
    expect(broker.streams()).toMatchObject([{ ref: "rog:default", key: "rog:default", live: true, readers: 2, conversations: ["keen-otter-a1b2"], width: 1280, height: 720 }]);
    first.close();
    expect(stream.aborted()).toBe(false);
    second.close();
    expect(stream.aborted()).toBe(true);
    expect(holds.map((hold) => hold.released)).toEqual([true]);
    expect(broker.streams()).toEqual([]);
    expect(audit.map((event) => event.action)).toEqual(["device.camera.stream.open", "device.camera.stream.close"]);
    expect(audit[0]?.actor).toEqual({ kind: "agent", conversationId: "keen-otter-a1b2" });
});

test("another size is another device stream, and a reader that falls behind gets the newest frame, never a backlog", async () => {
    const { broker, remoted } = brokerHarness();
    const full = await broker.open("rog:default");
    const small = await broker.open("rog:default", { width: 320, height: 240 });
    await remoted.openedCount(2);
    expect(remoted.opened.map((stream) => [stream.ask.width, stream.ask.height])).toEqual([
        [undefined, undefined],
        [320, 240],
    ]);
    remoted.opened[0]?.push(helloOf(), frameAt(1), frameAt(2), frameAt(3));
    await waitFor(() => expect(broker.streams().find((stream) => stream.key === "rog:default")?.live).toBe(true));
    const read = await readUntil(full.next, (item) => item.type === "frame" && item.seq === 3);
    expect(frameSeqs(read)).toEqual([3]);
    full.close();
    small.close();
});

test("a drop is reopened with backoff, readers read reconnecting and then the hole as a gap", async () => {
    const { broker, remoted, waits, releaseWait } = brokerHarness();
    const reader = await broker.open("rog:default");
    const first = await remoted.openedCount(1);
    first.push(helloOf(), frameAt(1, 100), tickAt(1_000));
    await readUntil(reader.next, (item) => item.type === "frame");
    first.cut();
    expect((await readUntil(reader.next, (item) => item.type === "reconnecting")).at(-1)).toMatchObject({ type: "reconnecting", reason: "the stream from the computer dropped" });
    await waitFor(() => expect(waits).toEqual([BACKOFF_MS[0]]));
    releaseWait();
    const second = await remoted.openedCount(2);
    second.push(helloOf(), frameAt(2, 3_000));
    const back = await readUntil(reader.next, (item) => item.type === "frame");
    expect(back).toEqual([
        { type: "gap", fromMs: VECTOR_WALL_MS + 1_000, toMs: VECTOR_WALL_MS + 3_000, reason: "reconnecting" },
        expect.objectContaining({ type: "frame", seq: 2 }),
    ]);
    reader.close();
});

test("the switch going off mid-stream ends every reader as revoked, in the card's words, and closes the stream", async () => {
    const { broker, remoted, holds } = brokerHarness();
    const a = await broker.open("rog:default");
    const b = await broker.open("rog:default");
    const stream = await remoted.openedCount(1);
    stream.push(helloOf(), frameAt(1), { type: "end", reason: "revoked" });
    for (const reader of [a, b]) {
        expect((await readUntil(reader.next, (item) => item.type === "end")).at(-1)).toEqual({
            type: "end",
            reason: "revoked",
            message: `Turn on "See through its cameras" on rog's card to let this sandbox see through its cameras.`,
        });
        expect(await reader.next()).toBeUndefined();
    }
    expect(holds.map((hold) => hold.released)).toEqual([true]);
    expect(broker.streams()).toEqual([]);
});

test("refusals are said before anything opens: not a ref, no such computer, the switch off, an agent too old", async () => {
    const off = brokerHarness({ sees: false });
    await expect(off.broker.open("rog:default")).rejects.toEqual(new CameraRefused(403, `Turn on "See through its cameras" on rog's card to let this sandbox see through its cameras.`));
    await expect(off.broker.open("rog")).rejects.toMatchObject({ status: 400 });
    await expect(off.broker.open("omen:default")).rejects.toEqual(new CameraRefused(404, `no computer called "omen" is connected to this sandbox`));
    const old = brokerHarness({ refusal: () => "The agent on \"rog\" is too old to let this sandbox see through its cameras." });
    await expect(old.broker.snapshot("rog:default", {}, { label: "a test" })).rejects.toMatchObject({ status: 409 });
    expect([...off.remoted.opened, ...old.remoted.opened]).toEqual([]);
    expect(off.holds).toEqual([]);
});

test("a camera that will not open, asked FIRST_TRIES times, ends its readers saying why rather than asking forever", async () => {
    const { broker, remoted, waits, releaseWait } = brokerHarness();
    for (let tries = 0; tries < 3; tries += 1) {
        remoted.refuseNext({ ok: false, status: 503, error: "the OS's camera privacy setting is off for desktop programs" });
    }
    const reader = await broker.open("rog:default");
    const waiting = readUntil(reader.next, (item) => item.type === "end");
    await waitFor(() => expect(waits).toHaveLength(1));
    releaseWait();
    await waitFor(() => expect(waits).toHaveLength(2));
    releaseWait();
    expect((await waiting).at(-1)).toEqual({ type: "end", reason: "error", message: "the OS's camera privacy setting is off for desktop programs" });
});

test("a snapshot takes a running stream's fresh frame, else asks the computer, and each is audited", async () => {
    const { broker, remoted, audit, setNow } = brokerHarness();
    remoted.snapshotNext({ ok: true, jpeg: Buffer.from([0xff, 0xd8, 0x01, 0xff, 0xd9]), wallMs: 1_700_000_000_000 });
    const asked = await broker.snapshot("rog:default", { width: 640 }, { label: "host-camera in a terminal" });
    expect(asked).toMatchObject({ fromStream: false, wallMs: 1_700_000_000_000 });
    const reader = await broker.open("rog:default");
    (await remoted.openedCount(1)).push(helloOf(), frameAt(7, 500));
    await readUntil(reader.next, (item) => item.type === "frame");
    const off = await broker.snapshot("rog:default", {}, { label: "a test" });
    expect(off).toMatchObject({ fromStream: true, wallMs: VECTOR_WALL_MS + 500 });
    expect([...off.jpeg]).toEqual([0xff, 0xd8, 0xff, 0xd9, 7]);
    // Stale, or a size the stream is not at: the computer is asked.
    setNow(1_000_000 + 10_000);
    await expect(broker.snapshot("rog:default", {}, { label: "a test" })).rejects.toEqual(new CameraRefused(503, "no snapshot scripted"));
    reader.close();
    expect(audit.filter((event) => event.action === "device.camera.snapshot").map((event) => event.details)).toEqual([
        { camera: "rog:default", bytes: 5, fromStream: false, width: 640 },
        { camera: "rog:default", bytes: 5, fromStream: true },
    ]);
});

test("controls are read and set, a refusal names the control, and each change is audited", async () => {
    const { broker, remoted, audit } = brokerHarness();
    remoted.useControls([ZOOM, FOCUS]);
    expect(await broker.controls("rog:default")).toEqual([ZOOM, FOCUS]);
    const after = await broker.setControls("rog:default", { zoom: 200, focus: "auto" }, { conversationId: "keen-otter-a1b2", label: "the camera tools" });
    expect(after.map((control) => [control.id, control.value, control.auto])).toEqual([
        ["zoom", 200, false],
        ["focus", 30, true],
    ]);
    remoted.refuseSet({ ok: false, status: 400, error: "out of range", control: "zoom" });
    await expect(broker.setControls("rog:default", { zoom: 9_000 }, { label: "a test" })).rejects.toEqual(new CameraRefused(400, "the camera cannot take zoom: out of range"));
    await expect(broker.setControls("rog:default", {}, { label: "a test" })).rejects.toMatchObject({ status: 400 });
    expect(audit.map((event) => [event.action, event.details])).toEqual([
        ["device.camera.controls.set", { camera: "rog:default", set: { zoom: 200, focus: "auto" }, outcome: "done" }],
        ["device.camera.controls.set", { camera: "rog:default", set: { zoom: 9_000 }, outcome: "refused", reason: "out of range" }],
    ]);
});

test("the listing has remoted's cameras where it answers, the card's default where it does not, and only agents that can lend them", async () => {
    const { broker, remoted } = brokerHarness({ devices: ["rog", "omen", "radarsu-server"], advertises: (device) => device !== "radarsu-server", refusal: (device) => (device === "omen" ? `"omen" is not connected right now` : undefined) });
    remoted.list([
        { id: "asus-fhd-webcam-3f2a1c", label: "ASUS FHD webcam", kind: "color", facing: "front", available: true, granted: true, formats: [{ width: 1280, height: 720, fps: 30, encoding: "mjpeg" }], controls: [ZOOM], watchers: 0 },
        { id: "asus-ir-camera-0b7e11", label: "ASUS IR camera", kind: "infrared", facing: "front", available: true, granted: false, watchers: 0 },
    ]);
    const listed = await broker.cameras();
    expect(listed.map((camera) => [camera.ref, camera.granted, camera.reason])).toEqual([
        ["omen:default", false, `"omen" is not connected right now`],
        ["rog:asus-fhd-webcam-3f2a1c", true, undefined],
        ["rog:asus-ir-camera-0b7e11", false, `Turn on "See through its cameras" on rog's card to let this sandbox see through its cameras.`],
    ]);
    expect(listed[1]).toMatchObject({ formats: [{ width: 1280, height: 720 }], controls: [ZOOM], live: false, readers: 0 });
});
