import { checkKeyLog, type KeyLog, type Verdict } from "@intentic/network-protocol";
import type { NodeStore } from "./node-store.js";
import { suiteVerify } from "./suite-verify.js";

/* AN AUTHOR'S KEY LOG AS THIS NODE READS IT: the statements it holds, any more it was handed or fetched, and the genesis it
   already holds, which a second genesis never displaces (key-log.ts, the genesis rule). Every check of a key log here goes
   through this, so a thief holding an old genesis key cannot fork an author this node already holds at place 0. */

export const heldKeyLog = (store: Pick<NodeStore, `statements` | `genesisOf`>, author: string, more: readonly unknown[] = []): Verdict<KeyLog> =>
    checkKeyLog(author, [...store.statements(author), ...more], suiteVerify, { genesis: store.genesisOf(author) });
