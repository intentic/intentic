import { STATE_DIR } from "@intentic/constants";
import { isPcFile } from "@intentic/sandbox-contract/schemas/sends";
import { useWorkspaceTree } from "../../../../models/workspace/tree/useWorkspaceTree";

// THE INSTALLER ONCE IT DID ITS WORK: offered for deletion where it is a file the reader can see in the workspace. One handed to
// "Install from a file…" is kept among the sandbox's own records and goes with them, and one on the PC is that computer's.

export const canDeleteInstaller = (path: string): boolean => !isPcFile(path) && !path.startsWith(`${STATE_DIR}/`);

/** What deletes one, taken in a component's setup: the press on a receipt comes when that component may be gone. */
export const useInstallerDelete = (): ((path: string) => Promise<void>) => {
    const { removeEntries } = useWorkspaceTree();
    return async (path) => void (await removeEntries([path]));
};
