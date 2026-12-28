import type { SendSource } from "@intentic/sandbox-contract/schemas/sends";
import { sandboxRawUpload } from "../../client/sandbox/sandboxRawUpload";
import { uuid } from "../../lib/uuid";

/**
 * Puts a file of the computer in front of the person into the sandbox for one send, in parts, so it can be as large as any
 * upload: what a message carries past the size it takes whole.
 */
export const uploadToSend = async (
    file: File,
    { at, onProgress, signal }: { readonly at: string; readonly onProgress: (loaded: number) => void; readonly signal: AbortSignal },
): Promise<SendSource> => {
    const upload = uuid();
    await sandboxRawUpload(`POST /sends/upload`, file, { query: { upload, total: String(file.size) }, at, onProgress, signal });
    return { kind: `upload`, upload, name: file.name };
};
