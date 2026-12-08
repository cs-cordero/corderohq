import type { Category, CategoryGroup } from "../../types";

// The rules of the Arrange mode: the order of the groups and of the categories, the reorder lists, the
// name checks, and the state of the open forms. Nothing here calls the API.

/** The UI state of Arrange mode: the open forms, the open rename, and the open confirmation. */
export interface ArrangeUi {
    newCategory: { name: string; groupId: string; amount: number | null } | null;
    /** The text of the "New group" form, or null when the form is closed. */
    newGroup: string | null;
    rename: { kind: "group" | "category"; id: string; name: string } | null;
    confirm:
        | { kind: "deleteGroup"; id: string }
        /** `affectedMonths` is null before the first call, and the list of the 409 after it. */
        | { kind: "deactivate"; id: string; affectedMonths: string[] | null }
        | null;
    showInactive: boolean;
}

export const CLOSED_UI: ArrangeUi = {
    newCategory: null,
    newGroup: null,
    rename: null,
    confirm: null,
    showInactive: false,
};

/** True when leaving would lose work: an open rename, or a form with text or an amount in it. */
export function arrangeDirty(ui: ArrangeUi): boolean {
    if (ui.rename !== null) return true;
    if ((ui.newGroup ?? "").trim() !== "") return true;
    const form = ui.newCategory;
    return form !== null && (form.name.trim() !== "" || (form.amount ?? 0) !== 0);
}

/** The groups in order. A system group, such as Unassigned, always comes last. */
export function sortGroups(groups: readonly CategoryGroup[]): CategoryGroup[] {
    return [...groups].sort((a, b) => Number(a.system) - Number(b.system) || a.order - b.order);
}

/** The categories of a group, active and inactive, in their order. */
export function categoriesOf(groupId: string, categories: readonly Category[]): Category[] {
    return categories
        .filter((c) => c.groupId === groupId)
        .sort((a, b) => a.orderInGroup - b.orderInGroup || a.name.localeCompare(b.name));
}

/** True if the page shows the group. A system group shows only with "Show deactivated", or with an active category. */
export function groupVisible(group: CategoryGroup, categories: readonly Category[], showInactive: boolean): boolean {
    if (!group.system) return true;
    return showInactive || categories.some((c) => c.groupId === group.groupId && c.active);
}

/** Swap an item with the one above it (-1) or below it (+1). An item at the end stays. */
function swap(ids: readonly string[], index: number, step: -1 | 1): string[] {
    const other = index + step;
    if (index < 0 || other < 0 || other >= ids.length) return [...ids];
    const next = [...ids];
    [next[index], next[other]] = [next[other], next[index]];
    return next;
}

/** The order of the groups that are not system groups, after a move of one group up or down. */
export function moveGroup(groups: readonly CategoryGroup[], groupId: string, step: -1 | 1): string[] {
    const ids = sortGroups(groups)
        .filter((g) => !g.system)
        .map((g) => g.groupId);
    return swap(ids, ids.indexOf(groupId), step);
}

/**
 * The order of all the categories of a group after a move of one category up or down. The move is
 * among the rows that show, so a hidden inactive category does not block it. The list still holds
 * each category of the group, because the server requires all of them.
 */
export function moveCategory(
    inGroup: readonly Category[],
    visibleIds: readonly string[],
    categoryId: string,
    step: -1 | 1,
): string[] {
    const all = inGroup.map((c) => c.categoryId);
    const neighbour = visibleIds[visibleIds.indexOf(categoryId) + step];
    if (neighbour === undefined) return all;
    const from = all.indexOf(categoryId);
    const to = all.indexOf(neighbour);
    const next = [...all];
    [next[from], next[to]] = [next[to], next[from]];
    return next;
}

/** True if another item has the same name, with no regard to case or outer white space. */
export function nameTaken(name: string, items: readonly { id: string; name: string }[], excludeId?: string): boolean {
    const wanted = name.trim().toLowerCase();
    return wanted !== "" && items.some((item) => item.id !== excludeId && item.name.trim().toLowerCase() === wanted);
}

/** The question before the delete of a group. Its inactive categories move to Unassigned. */
export function deleteGroupText(group: CategoryGroup, categories: readonly Category[]): string {
    const inactive = categories.filter((c) => c.groupId === group.groupId && !c.active).length;
    if (inactive === 0) return `Delete ${group.name}? It has no categories.`;
    const noun = inactive === 1 ? "category moves" : "categories move";
    return `Delete ${group.name}? Its ${inactive} deactivated ${noun} to Unassigned.`;
}
