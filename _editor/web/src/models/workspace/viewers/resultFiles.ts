import { sandboxBlob } from "../../../client/sandbox/sandboxClient";
import { saveBlob } from "../../../lib/files/saveBlob";
import { basename } from "@intentic/ui/path";

export const readResult = (id: string, path: string, at?: string): Promise<Blob> =>
    sandboxBlob(`/agents/${encodeURIComponent(id)}/documents/raw?${new URLSearchParams({ path })}`, undefined, at);

export const saveResult = async (id: string, path: string, at?: string): Promise<void> => saveBlob(await readResult(id, path, at), basename(path));
