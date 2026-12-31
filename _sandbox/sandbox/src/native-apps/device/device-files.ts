import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import { ARTIFACT_CHUNK_BYTES, ArtifactFileNameSchema } from "@intentic/sandbox-contract/schemas/device-artifacts";
import type { DeviceAppJob } from "@intentic/sandbox-contract/schemas/device-apps";
import { sha256OfFile } from "../../s2s/files/files-listing.js";
import { AppRefusal, type FileInstalling } from "../source.js";
import { type DeviceAppsContext, pressable } from "./device-context.js";
import { fileTypesOf } from "./device-places.js";

/* AN INSTALLER RUN ON ONE OF THE OWNER'S COMPUTERS (2026-12-31): the file sent there, then opened by its machine agent as
   its person would open it, wizard and administrator prompt on their own screen. A Setup.exe downloaded in the sandbox
   belongs on a real Windows where there is one: nothing has to be added here, and the app is on the computer it was made
   for. */

// The folder of the computer's staging they are filed in, whichever app each is.
const STAGED_AS = "installers";

// Its own name where the computer takes it, so what the person sees there is what they downloaded.
const nameThere = (name: string): string => {
    const plain = name.replaceAll(/[^A-Za-z0-9 ._()+-]/gu, "_");
    return ArtifactFileNameSchema.safeParse(plain).success ? plain : `installer${extname(plain)}`;
};

/** Sends the installer to `device` and opens it there; the job its agent keeps from then on. */
export const openInstallerOn = async (context: DeviceAppsContext, device: string, path: string, { file, name, listing, say, signal }: FileInstalling): Promise<DeviceAppJob> => {
    const taken = fileTypesOf(await pressable(context, device));
    if (!taken.includes(extname(path).toLowerCase())) {
        throw new AppRefusal("invalid", taken.length === 0 ? `"${device}" installs with its package manager, not from a file.` : `"${device}" installs from ${taken.join(" and ")} files only.`);
    }
    const { size } = await stat(file);
    const sending = (done: number): void => say({ phase: "download", progress: { done, total: size }, detail: `Sending it to ${device}` });
    const chunks = async function* (): AsyncGenerator<Buffer> {
        let sent = 0;
        for await (const chunk of createReadStream(file, { highWaterMark: ARTIFACT_CHUNK_BYTES })) {
            signal.throwIfAborted();
            yield chunk;
            sent += chunk.length;
            sending(sent);
        }
    };
    sending(0);
    const at = await context.machine.send(device, { name: STAGED_AS, kind: "file", fileName: nameThere(basename(path)), size, sha256: await sha256OfFile(file) }, chunks());
    // a cancel that came as the last of it went
    signal.throwIfAborted();
    return await context.machine.installFile(device, { path: at, name, listing });
};
