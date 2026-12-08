import type { Account, IncomeSource, Person } from "../../types";

/** One person in the draft. A new person has no `personId` until the save creates it. */
export interface PersonDraft {
    /** A stable key for React: the personId, or a temporary key for a new person. */
    key: string;
    personId?: string;
    name: string;
    birthYearMonth: string;
}

/** One request of the save, in the order that the save sends them. */
export type SaveStep =
    | { kind: "delete"; personId: string; name: string }
    | { kind: "update"; personId: string; name?: string; birthYearMonth?: string }
    | { kind: "create"; key: string; name: string; birthYearMonth: string };

/** The draft of the people that the server holds. */
export function draftOf(people: readonly Person[]): PersonDraft[] {
    return people.map((p) => ({
        key: p.personId,
        personId: p.personId,
        name: p.name,
        birthYearMonth: p.birthYearMonth,
    }));
}

/**
 * The requests that make the server match the draft: first the deletes, then the changes of the people
 * that stay, then the new people. A step that passed is not in the list again, because the page then loads
 * the server data again, and a created person gets its personId in the draft.
 */
export function saveSteps(server: readonly Person[], draft: readonly PersonDraft[]): SaveStep[] {
    const kept = new Set(draft.flatMap((d) => (d.personId ? [d.personId] : [])));
    const deletes: SaveStep[] = server
        .filter((p) => !kept.has(p.personId))
        .map((p) => ({ kind: "delete", personId: p.personId, name: p.name }));
    const byId = new Map(server.map((p) => [p.personId, p]));
    const updates: SaveStep[] = [];
    const creates: SaveStep[] = [];
    for (const d of draft) {
        const stored = d.personId ? byId.get(d.personId) : undefined;
        if (!d.personId) {
            creates.push({ kind: "create", key: d.key, name: d.name.trim(), birthYearMonth: d.birthYearMonth });
        } else if (stored) {
            const name = d.name.trim() !== stored.name ? d.name.trim() : undefined;
            const birth = d.birthYearMonth !== stored.birthYearMonth ? d.birthYearMonth : undefined;
            if (name !== undefined || birth !== undefined) {
                updates.push({
                    kind: "update",
                    personId: d.personId,
                    ...(name !== undefined ? { name } : {}),
                    ...(birth !== undefined ? { birthYearMonth: birth } : {}),
                });
            }
        }
    }
    return [...deletes, ...updates, ...creates];
}

/** The tag of a person in the draft, or null when the person has no pending change. */
export function pendingTag(server: readonly Person[], person: PersonDraft): string | null {
    if (!person.personId) return "New · unsaved";
    const stored = server.find((p) => p.personId === person.personId);
    if (stored && (stored.name !== person.name.trim() || stored.birthYearMonth !== person.birthYearMonth)) {
        return "Changed · unsaved";
    }
    return null;
}

/** The problems of a name and a birth month. `key` is the person in edit, which may keep its own name. */
export function personProblems(
    name: string,
    birthYearMonth: string,
    draft: readonly PersonDraft[],
    currentMonth: string,
    key?: string,
): { name?: string; birth?: string } {
    const problems: { name?: string; birth?: string } = {};
    const trimmed = name.trim();
    if (trimmed === "") problems.name = "Enter a name.";
    else if (trimmed.length > 100) problems.name = "Use at most 100 characters.";
    else if (draft.some((d) => d.key !== key && d.name.trim().toLowerCase() === trimmed.toLowerCase())) {
        problems.name = "Someone in the household already has that name.";
    }
    if (birthYearMonth === "") problems.birth = "Choose a birth month.";
    else if (birthYearMonth > currentMonth) problems.birth = "The birth month can't be in the future.";
    return problems;
}

/** What one person owns, as the row shows it. */
export interface Ownership {
    /** "None" when the person owns no income source. */
    sources: string;
    /** "None" when the person owns no account. */
    accounts: string;
    /** True when the person owns something. The server then refuses a delete. */
    owns: boolean;
}

/**
 * The income sources and the accounts of a person. Inactive accounts and deactivated sources count too,
 * because the server refuses the delete of a person who owns any of them.
 */
export function ownershipOf(
    personId: string | undefined,
    accounts: readonly Account[],
    sources: readonly IncomeSource[],
): Ownership {
    if (!personId) return { sources: "None", accounts: "None", owns: false };
    const ownSources = sources
        .filter((s) => s.owners.includes(personId))
        .map((s) => (s.owners.length > 1 ? `${s.label} (joint)` : s.label));
    const owned = accounts.filter((a) => a.owners.includes(personId));
    const alone = owned.filter((a) => a.owners.length === 1).map((a) => a.name);
    const joint = owned.length - alone.length;
    const jointText = joint === 0 ? "" : `${joint} joint ${joint === 1 ? "account" : "accounts"}`;
    const accountParts = [alone.join(", "), jointText].filter((part) => part !== "");
    return {
        sources: ownSources.length > 0 ? ownSources.join(", ") : "None",
        accounts: accountParts.length > 0 ? accountParts.join(" · ") : "None",
        owns: ownSources.length > 0 || owned.length > 0,
    };
}

/** The text after a save, such as "Saved 2 changes to the household." */
export function savedText(count: number): string {
    return `Saved ${count} ${count === 1 ? "change" : "changes"} to the household.`;
}
