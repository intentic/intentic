import { gapsIn, hangShare, HUNG_SHARE, hungShareBox, type RunningProcess } from "@intentic/testing/sandbox-box";
import { answered, faultCase, FILE_READ, readableFile, readyBox, seconds, sleep, WATCHED_MS, wentOn } from "../case.js";

// What carries the bytes of files (_sandbox/filesd), broken by itself, and a disk that hangs under it.

const isFilesd = ({ args }: RunningProcess): boolean => args.includes("/intentic-filesd ");
const NOTICED_MS = 1_000;
const BACK_WITHIN_MS = 5_000;

export const filesdKilled = faultCase({
    name: "filesd-killed",
    breaks: "the program that carries files is killed",
    checks: {
        files: { expect: `no read of a file waits longer than ${seconds(NOTICED_MS)}`, today: "holds" },
        back: {
            expect: `it is there again within ${seconds(BACK_WITHIN_MS)}`,
            today: "fails",
            because: "there is no such program: the daemon itself reads every file it serves",
            holdsWith: ["filesd"],
        },
    },
    run: async (bench) => {
        const box = await readyBox(bench, "filesd-killed");
        const { hand } = box;
        await readableFile(box);
        const before = (await hand.processes()).find(isFilesd);
        await hand.watch("files", { path: FILE_READ, timeoutMs: 1_000, everyMs: 50 });
        const at = before === undefined ? await hand.now() : await hand.signal(before.pid, "SIGKILL");
        let back: number | undefined;
        while (back === undefined && (await hand.now()) - at < WATCHED_MS) {
            const now = (await hand.processes()).find(isFilesd);
            back = now !== undefined && now.pid !== before?.pid ? (await hand.now()) - at : undefined;
            await sleep(50);
        }
        await sleep(2_000);
        const files = gapsIn(await hand.watched("files"), answered);
        return {
            files: { held: files.longestMs <= NOTICED_MS, saw: `${seconds(files.longestMs)} without one`, figures: { filesGapMs: files.longestMs } },
            back: {
                held: before !== undefined && back !== undefined && back <= BACK_WITHIN_MS,
                saw: before === undefined ? "it never ran" : back === undefined ? "it stayed gone" : `after ${String(back)} ms`,
                ...(back === undefined ? {} : { figures: { backMs: back } }),
            },
        };
    },
});

const DOWN_BYTES = 8 * 1024 ** 3;
const UP_BYTES = 200 * 1024 ** 2;
const UP_PER_SECOND = "10M";
const STARTS_WITHIN_MS = 30_000;

export const daemonKilledMidway = faultCase({
    name: "daemon-killed-midway",
    breaks: "the daemon is killed while one file is downloaded and another saved",
    checks: {
        download: {
            expect: "the download reaches its end",
            today: "fails",
            because: "its bytes pass through the daemon",
            holdsWith: ["filesd"],
        },
        save: { expect: "the file is saved whole", today: "fails", because: "its bytes pass through the daemon", holdsWith: ["filesd"] },
    },
    run: async (bench) => {
        const box = await readyBox(bench, "daemon-killed-midway");
        const { hand } = box;
        await readableFile(box);
        // Holes, so that it takes no disk and nothing but the way to the client limits it.
        await box.exec(`truncate -s ${String(DOWN_BYTES)} /work/large.bin`);
        const daemon = await box.daemon();
        const save = box
            .exec(
                `head -c ${String(UP_BYTES)} /dev/zero | curl -s -o /dev/null -w '%{http_code}' --limit-rate ${UP_PER_SECOND} -H 'content-type: application/octet-stream' ` +
                    "--data-binary @- 'http://127.0.0.1:8787/workspace/upload?path=saved.bin'",
            )
            .catch(() => "0");
        // Under way once some of it is on the disk, beside where it goes: curl reads all of it before it sends any.
        const startsBy = Date.now() + STARTS_WITHIN_MS;
        while ((await box.exec("find /work -maxdepth 1 -name '*saved.bin*' -size +0")).trim() === "") {
            if (Date.now() > startsBy) {
                throw new Error("nothing of the save reached the disk");
            }
        }
        const download = hand
            .download("/workspace/raw?path=large.bin")
            .catch((error: unknown) => ({ status: 0, bytes: 0, ms: 0, why: String(error) }));
        await sleep(1_000);
        await hand.signal(daemon.pid, "SIGKILL");
        const [got, saved] = await Promise.all([download, save]);
        const size = Number(await box.exec("stat -c %s /work/saved.bin 2>/dev/null || echo 0"));
        return {
            download: {
                held: got.status === 200 && got.bytes === DOWN_BYTES,
                saw: `${String(Math.floor(got.bytes / 1024 ** 2))} of ${String(DOWN_BYTES / 1024 ** 2)} MB`,
            },
            save: {
                held: saved.trim() === "200" && size === UP_BYTES,
                saw: `answered ${saved.trim()}, ${String(Math.floor(size / 1024 ** 2))} of ${String(UP_BYTES / 1024 ** 2)} MB`,
            },
        };
    },
});

// More than Node has threads for files, and no more than somebody opening a folder of pictures asks for.
const READS = 40;

export const shareHangs = faultCase({
    name: "share-hangs",
    breaks: `a network share in the workspace hangs with ${String(READS)} reads on it`,
    checks: {
        files: {
            expect: "every other file stays readable",
            today: "fails",
            because: "the daemon reads every disk with the same few threads, and the share holds them all",
            holdsWith: ["filesd"],
        },
        vitals: { expect: "netd goes on answering for the sandbox", today: "holds" },
    },
    run: async (bench) => {
        const box = await hungShareBox({ ...bench, name: "share-hangs" });
        const { hand } = box;
        await readableFile(box);
        await hangShare(box);
        const stuck = Array.from({ length: READS }, (_, n) =>
            hand.ask({ path: `/workspace/raw?path=${HUNG_SHARE}/${String(n)}.png`, timeoutMs: WATCHED_MS + 4_000 }),
        );
        await sleep(1_000);
        await Promise.all([
            hand.watch("files", { path: FILE_READ, timeoutMs: 1_000 }),
            hand.watch("vitals", { path: "/system/vitals", timeoutMs: 1_000 }),
        ]);
        await sleep(WATCHED_MS);
        const [files, vitals] = await Promise.all([hand.watched("files"), hand.watched("vitals")]);
        const served = (await Promise.all(stuck)).filter(({ status }) => status === 200 || status === 404).length;
        if (served > 0) {
            throw new Error(`${String(served)} reads of the share were answered, so it never hung`);
        }
        return { files: wentOn(files), vitals: wentOn(vitals) };
    },
});
