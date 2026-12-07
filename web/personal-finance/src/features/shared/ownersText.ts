import type { Person } from "../../types";

/**
 * The owners of a source or an account as one short text. One owner shows the name. Both people of a
 * two-person household show "Joint". Else the first two names, and "+n" for the others.
 */
export function ownersText(ownerIds: readonly string[], people: readonly Person[]): string {
    const names = ownerIds.map((id) => people.find((p) => p.personId === id)?.name ?? "Unknown person");
    if (names.length === 1) return names[0];
    if (names.length === 2 && people.length === 2) return "Joint";
    const shown = names.slice(0, 2).join(", ");
    return names.length > 2 ? `${shown}, +${names.length - 2}` : shown;
}
