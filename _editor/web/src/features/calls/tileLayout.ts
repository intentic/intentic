// WHERE EACH PICTURE OF A CALL STANDS, for a stage of a given size. Pure, so each arrangement is tested by value
// (tileLayout.test.ts); the stage places every tile by the box it gets here, so one moving to another place is the same
// picture moving and never a new one starting.

export interface Room {
    readonly width: number;
    readonly height: number;
}
export interface Box extends Room {
    readonly left: number;
    readonly top: number;
}
export interface Tile {
    readonly key: string;
    /** The reader's own face. */
    readonly own: boolean;
}

const TILE_GAP = 8;
const FLOATING_GAP = 12;
// The shape a tile is judged by: between a laptop's camera and a phone's held upright, so neither loses much.
const SHAPE = 4 / 3;
// Any wider or taller than this and a face in it is a strip.
const WIDEST = 16 / 9;
const TALLEST = 3 / 4;

/** Columns and rows for `count` tiles alike, whichever way shows them largest. */
const gridFor = (count: number, room: Room): { readonly columns: number; readonly rows: number; readonly tile: Room } => {
    let best: { columns: number; rows: number; tile: Room; area: number } | undefined;
    for (let columns = 1; columns <= count; columns += 1) {
        const rows = Math.ceil(count / columns);
        const cell = { width: (room.width - TILE_GAP * (columns - 1)) / columns, height: (room.height - TILE_GAP * (rows - 1)) / rows };
        const seen = Math.min(cell.width, cell.height * SHAPE);
        const area = (seen * seen) / SHAPE;
        if (best === undefined || area > best.area) {
            const tile = { width: Math.min(cell.width, cell.height * WIDEST), height: Math.min(cell.height, cell.width / TALLEST) };
            best = { columns, rows, tile, area };
        }
    }
    return best ?? { columns: 1, rows: 1, tile: room };
};

const grid = (tiles: readonly Tile[], room: Room, at: { left: number; top: number }): [string, Box][] => {
    const { columns, rows, tile } = gridFor(tiles.length, room);
    const height = rows * tile.height + (rows - 1) * TILE_GAP;
    return tiles.map(({ key }, index) => {
        const row = Math.floor(index / columns);
        // The last row may be short, and stands in the middle.
        const across = row === rows - 1 ? tiles.length - row * columns : columns;
        const width = across * tile.width + (across - 1) * TILE_GAP;
        return [
            key,
            {
                left: at.left + (room.width - width) / 2 + (index % columns) * (tile.width + TILE_GAP),
                top: at.top + (room.height - height) / 2 + row * (tile.height + TILE_GAP),
                width: tile.width,
                height: tile.height,
            },
        ];
    });
};

/**
 * A box for every tile. `large` has the room and the others stand along its side or foot. Two people see each other: the
 * other fills the stage and the reader's own picture floats in its corner. More of them share it evenly.
 */
export const layoutTiles = (tiles: readonly Tile[], room: Room, large?: string): ReadonlyMap<string, Box> => {
    if (room.width <= 0 || room.height <= 0) {
        return new Map();
    }
    const main = tiles.find((tile) => tile.key === large);
    const rest = tiles.filter((tile) => tile !== main);
    if (main !== undefined && rest.length > 0) {
        const beside = room.width > room.height * 1.1;
        if (beside) {
            const fits = (room.height - TILE_GAP * (rest.length - 1)) / rest.length;
            const width = Math.min(280, Math.max(140, room.width * 0.2), Math.max(80, fits * WIDEST));
            const height = Math.min(fits, width / SHAPE);
            const left = room.width - width;
            const top = (room.height - rest.length * height - (rest.length - 1) * TILE_GAP) / 2;
            return new Map([
                [main.key, { left: 0, top: 0, width: left - TILE_GAP, height: room.height }],
                ...rest.map((tile, index): [string, Box] => [tile.key, { left, top: top + index * (height + TILE_GAP), width, height }]),
            ]);
        }
        const height = Math.min(140, Math.max(72, room.height * 0.18));
        const above = room.height - height - TILE_GAP;
        return new Map([[main.key, { left: 0, top: 0, width: room.width, height: above }], ...grid(rest, { width: room.width, height }, { left: 0, top: above + TILE_GAP })]);
    }
    const others = tiles.filter((tile) => !tile.own);
    const own = tiles.find((tile) => tile.own);
    const [other] = others;
    if (own !== undefined && other !== undefined && others.length === 1) {
        const upright = room.height > room.width;
        const width = Math.min(upright ? 132 : 240, room.width * 0.3);
        const height = upright ? width / TALLEST : width / WIDEST;
        return new Map([
            [other.key, { left: 0, top: 0, ...room }],
            [own.key, { left: room.width - width - FLOATING_GAP, top: room.height - height - FLOATING_GAP, width, height }],
        ]);
    }
    return tiles.length === 1 && tiles[0] !== undefined ? new Map([[tiles[0].key, { left: 0, top: 0, ...room }]]) : new Map(grid(tiles, room, { left: 0, top: 0 }));
};

// Under this a tile is a glance at who is there, and bars round the picture would leave little of it.
const GLANCE = 200;

/** Whether a picture may fill its tile, its edges cut, or is shown whole: past this much is lost, a face among it. */
export const fillsTile = (picture: Room, tile: Room): boolean => {
    if (picture.width <= 0 || picture.height <= 0 || tile.width <= 0 || tile.height <= 0) {
        return true;
    }
    if (tile.height < GLANCE && tile.width < GLANCE) {
        return true;
    }
    const ratio = picture.width / picture.height / (tile.width / tile.height);
    return ratio > 0.55 && ratio < 1.8;
};

/** How many lines of a picture its tile shows it over, which is all of it worth sending. */
export const linesDrawn = (picture: Room, tile: Room, fills: boolean): number => {
    if (picture.width <= 0 || picture.height <= 0) {
        return Math.round(tile.height);
    }
    const scale = (fills ? Math.max : Math.min)(tile.width / picture.width, tile.height / picture.height);
    return Math.round(picture.height * scale);
};
