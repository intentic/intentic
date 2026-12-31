import { docker, labelOf } from "@intentic/testing/sandbox-box";
import { type Bench, faultCase, FILE_READ, readableFile, readyBox, seconds, sleep, WATCHED_MS, wentOn } from "../case.js";

// ONE DISK UNDER EVERYTHING, AND FULL. On an owner's computer the workspace, /history and the container's own layer are on
// one disk, so filling a volume alone would leave the start script (which writes under /etc, /tmp and /run) a healthy disk
// no owner has. The box's root is therefore an overlay whose upper half is on the same small filesystem as /work and
// /history (onto-one-disk.sh), entered before the image's own entrypoint.
//
// The filesystem is a tmpfs volume of a fixed size: no loop device, which a CI job's engine may not hand out, and as strict
// about 0 bytes as any. Docker unmounts a tmpfs volume, and with it forgets every file, once no container has it mounted,
// which a restart of the only one does; so a second container that does nothing holds it for the length of the case.

const DISK = "/faults/disk";
const SIZE = "512m";
const DAEMON_WITHIN_MS = 60_000;
const CONTAINER_WITHIN_MS = 120_000;
const CONVERSATION = "faults-on-a-full-disk-aaaa";

const ONTO_ONE_DISK = `#!/bin/sh
set -e
mkdir -p ${DISK}/upper ${DISK}/scratch ${DISK}/work ${DISK}/history /whole
mount -t overlay overlay -o lowerdir=/,upperdir=${DISK}/upper,workdir=${DISK}/scratch /whole
for dir in /proc /sys /dev; do mount --rbind $dir /whole$dir; done
for file in /etc/hosts /etc/hostname /etc/resolv.conf; do mount --bind $file /whole$file; done
mkdir -p /whole/before /whole/work /whole/history
mount --bind ${DISK}/work /whole/work
mount --bind ${DISK}/history /whole/history
cd /whole
pivot_root . before
umount -l /before
cd /work
exec /usr/local/bin/docker-entrypoint.sh
`;

const holderOf = (volume: string): string => `${volume}-holder`;

const smallDisk = async ({ image, run }: Bench): Promise<string> => {
    const volume = `intentic-box-${run}-disk`;
    const label = ["--label", labelOf(run)];
    await docker(["volume", "create", ...label, "--opt", "type=tmpfs", "--opt", "device=tmpfs", "--opt", `o=size=${SIZE}`, volume]);
    await docker([
        "run",
        "--detach",
        "--name",
        holderOf(volume),
        ...label,
        "--volume",
        `${volume}:${DISK}`,
        "--entrypoint",
        "sleep",
        image,
        "infinity",
    ]);
    return volume;
};

export const diskFull = faultCase({
    name: "disk-full",
    breaks: "the disk under the whole sandbox has 0 bytes free",
    checks: {
        serves: { expect: "files stay readable", today: "holds" },
        daemon: { expect: `a daemon killed on it is ready again within ${seconds(DAEMON_WITHIN_MS)}`, today: "holds" },
        container: { expect: `the whole container, restarted on it, is ready within ${seconds(CONTAINER_WITHIN_MS)}`, today: "holds" },
        keeps: { expect: "the conversations are listed after it, and no file of theirs is set aside", today: "holds" },
    },
    run: async (bench) => {
        const volume = await smallDisk(bench);
        const box = await readyBox(bench, "disk-full", {
            // pivot_root is not on Docker's own list of allowed calls, whatever the capabilities.
            flags: ["--volume", `${volume}:${DISK}`, "--security-opt=seccomp=unconfined"],
            entrypoint: ["/bin/sh", "/faults/onto-one-disk.sh"],
            files: [{ to: "/faults/onto-one-disk.sh", content: ONTO_ONE_DISK }],
        });
        const { hand } = box;
        await readableFile(box);
        // A turn nobody can answer (no provider is connected) still opens its conversation.
        await hand.json({ method: "POST", path: "/agent", body: { prompt: "hello", conversationId: CONVERSATION } });
        await sleep(2_000);
        const free = async (): Promise<number> => Number((await box.exec("stat -f -c '%a' /history")).trim());
        await box.exec("cat /dev/zero > /history/filler 2> /dev/null || true");
        if ((await free()) !== 0) {
            throw new Error(`the disk was not filled: ${String(await free())} blocks are free`);
        }
        await hand.watch("files", { path: FILE_READ, timeoutMs: 2_000 });
        await sleep(WATCHED_MS);
        const files = await hand.watched("files");

        const killedAt = await hand.signal((await box.daemon()).pid, "SIGKILL");
        const again = await hand.ready({ after: killedAt, timeoutMs: DAEMON_WITHIN_MS });

        // As an update and a restored backup leave the conversation database: closed in order, so without the file SQLite
        // keeps beside it, which a full disk has no room to make again.
        await docker(["stop", "--timeout", "10", box.container]);
        await docker(["exec", holderOf(volume), "rm", "-f", `${DISK}/history/conversations.db-shm`]);
        await box.restart();
        const whole = await box.hand.ready({ timeoutMs: CONTAINER_WITHIN_MS });
        const { startedAt } = await box.state();
        const read = await box.hand.ask({ path: FILE_READ });
        const listed = await box.hand.ask({ path: `/agents/${CONVERSATION}` });
        const aside = (await box.exec("ls /history | grep -e corrupt -e damaged || true")).trim();
        const left = await free();
        if (left > 256) {
            throw new Error(`${String(left)} blocks came free on the way, so the restarts were not on a full disk`);
        }
        return {
            serves: wentOn(files),
            daemon: { held: again.ready, saw: again.ready ? `after ${seconds(again.at - killedAt)}` : again.last },
            container: {
                held: whole.ready && read.status === 200,
                saw: whole.ready ? `${seconds(whole.at - startedAt)} after it started, its files readable` : whole.last,
            },
            keeps: {
                held: listed.status === 200 && aside === "",
                saw: `the conversation answers ${String(listed.status)}${aside === "" ? "" : `; set aside: ${aside}`}`,
            },
        };
    },
});
