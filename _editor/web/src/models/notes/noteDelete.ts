import { t } from "@intentic/ui/i18n";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { queryClient } from "../../lib/queryPersistence";
import { rpcKey } from "../../lib/queryKeys";
import { useNotifications } from "../../workbench/notifications/notifications";

// Deleting a note from where it is listed: into the workspace trash, said with an Undo that takes exactly that one back.
// Always the shared workspace's copy, whichever conversation's files the Workspace happens to be showing.

export const deleteNote = async (path: string): Promise<void> => {
    const { say, warn } = useNotifications();
    const reread = (): Promise<void> => queryClient.invalidateQueries({ queryKey: rpcKey(`notes.list`) });
    const { trashed } = await sandboxRpc.workspace.delete({ path });
    await reread();
    say(
        t(`sandbox.agentNotes.deleted`),
        trashed === undefined
            ? undefined
            : async () => {
                  try {
                      await sandboxRpc.workspace.restore({ trashed });
                      await reread();
                  } catch {
                      warn(t(`workspace.fileVerbs.couldntRestore`));
                  }
              },
    );
};
