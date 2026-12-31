import type { NativeCard } from "../../../../app/environments/nativeApp";
import { formatAge } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import type { ChatSession } from "../../../../models/conversations/run/useChat-sessions";
import { ICONS } from "@intentic/ui/icons";
import { ROWS_TOLD } from "./nativeCards";

/** How many earlier chats stand under a search before a press brings the rest. */
const AT_REST = 5;

/** The earlier chats a search found that no card stands for, as the one card the app draws under its own results; undefined for none. */
export const earlierCard = (sessions: readonly ChatSession[], now: number, page: (session: string) => string): NativeCard | undefined =>
    sessions.length === 0
        ? undefined
        : {
              id: `earlier`,
              lane: `finished`,
              at: `under`,
              mark: { glyph: ICONS.history },
              title: t(`agents.boardLanes.inEarlierChats`, { count: sessions.length }),
              rows: sessions.slice(0, ROWS_TOLD).map(({ id, title, updatedAt, snippet }) => ({
                  id,
                  title,
                  end: formatAge(updatedAt, now),
                  ...(snippet === undefined ? {} : { note: snippet.text }),
                  path: page(id),
              })),
              rest: AT_REST,
              ...(sessions.length > ROWS_TOLD ? { beyond: sessions.length - ROWS_TOLD } : {}),
          };
