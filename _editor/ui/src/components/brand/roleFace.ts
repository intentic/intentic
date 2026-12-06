/** The identity available to role pickers, cards and extension rows. */
export interface RoleLike {
    readonly id: string;
    readonly label?: string;
}

export const FACE_SIZES = {
    pill: 22,
    row: 32,
    card: 48,
} as const;
