import type { Category, CategoryGroup } from "../../types";

/** One group of rows. `group` is null for the rows with no known group, which show last as "Ungrouped". */
export interface CategoryBucket<T> {
    group: CategoryGroup | null;
    rows: T[];
}

/**
 * Put rows into the category groups, in the order of the groups, and each row in the order of its
 * category in the group. Two rows with the same order are in the order of their names. A row whose category or group is not known goes into the last bucket, with no
 * group. A group with no rows is left out.
 *
 * The rows come from a route that does not return the group, such as the summary. So the group and the
 * order come from the category list.
 */
export function groupCategories<T extends { categoryId: string }>(
    rows: readonly T[],
    categories: readonly Category[],
    groups: readonly CategoryGroup[],
): CategoryBucket<T>[] {
    const categoryById = new Map(categories.map((c) => [c.categoryId, c]));
    const buckets = new Map<string, CategoryBucket<T>>();
    // A system group, such as Unassigned, comes after each other group, as in the list route.
    const sorted = [...groups].sort((a, b) => Number(a.system) - Number(b.system) || a.order - b.order);
    for (const group of sorted) {
        buckets.set(group.groupId, { group, rows: [] });
    }
    const ungrouped: CategoryBucket<T> = { group: null, rows: [] };

    for (const row of rows) {
        const groupId = categoryById.get(row.categoryId)?.groupId ?? "";
        (buckets.get(groupId) ?? ungrouped).rows.push(row);
    }

    const order = (row: T) => categoryById.get(row.categoryId)?.orderInGroup ?? Infinity;
    const name = (row: T) => categoryById.get(row.categoryId)?.name ?? "";
    const result = [...buckets.values(), ungrouped].filter((bucket) => bucket.rows.length > 0);
    for (const bucket of result) {
        bucket.rows.sort((a, b) => order(a) - order(b) || name(a).localeCompare(name(b)));
    }
    return result;
}
