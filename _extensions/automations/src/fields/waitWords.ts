/** A wait in the unit it reads best in: "30 s", "5 min", "1 h", "90 s". */
export const waitWords = (seconds: number): string =>
    seconds % 3600 === 0 ? `${seconds / 3600} h` : seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} s`;
