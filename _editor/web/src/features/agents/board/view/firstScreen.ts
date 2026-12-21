// What an empty board shows: ALWAYS THE LANES. A first board used to be a centred hero that turned into three columns the
// moment anything was sent, so a new reader met the board twice and learned the first one was a placeholder. Now a
// first run draws the lanes it will keep, with the first agent's slot in Active where its card will arrive, each empty
// lane saying what will land in it, and starters read off the workspace (models/starters/starters.ts) that fill the
// one composer (the chat's) and never send. A board that was cleared is the same lanes, empty, with the archive's door in
// Finished's header.

// The first run is nothing ever started here; the archive always opens onto the lanes it fills, never onto a slot.
export const firstRun = (started: boolean, archive: boolean): boolean => !started && !archive;
