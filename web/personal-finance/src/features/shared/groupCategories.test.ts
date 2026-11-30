import { describe, expect, it } from "vitest";
import type { Category, CategoryGroup } from "../../types";
import { type CategoryBucket, groupCategories } from "./groupCategories";

function group(groupId: string, order: number, system = false): CategoryGroup {
    return { groupId, name: groupId, order, createdAt: "", updatedAt: "", system };
}

function category(categoryId: string, groupId: string, orderInGroup: number): Category {
    return {
        categoryId,
        name: categoryId,
        active: true,
        createdAt: "",
        updatedAt: "",
        nameHistory: [],
        groupId,
        orderInGroup,
    };
}

const ids = (buckets: CategoryBucket<{ categoryId: string }>[]) =>
    buckets.map((b) => [b.group?.groupId ?? null, b.rows.map((r) => r.categoryId)]);

describe("groupCategories", () => {
    const groups = [group("variable", 2), group("unassigned", 0, true), group("fixed", 1)];
    const categories = [
        category("groceries", "variable", 1),
        category("restaurants", "variable", 0),
        category("rent", "fixed", 0),
        category("gifts", "unassigned", 0),
    ];

    it("orders the groups, with a system group last, and the rows in each group", () => {
        const rows = ["groceries", "gifts", "rent", "restaurants"].map((categoryId) => ({ categoryId }));
        expect(ids(groupCategories(rows, categories, groups))).toEqual([
            ["fixed", ["rent"]],
            ["variable", ["restaurants", "groceries"]],
            ["unassigned", ["gifts"]],
        ]);
    });

    it("puts a row with no known category last, with no group, and leaves out empty groups", () => {
        const rows = [{ categoryId: "unknown" }, { categoryId: "rent" }];
        expect(ids(groupCategories(rows, categories, groups))).toEqual([
            ["fixed", ["rent"]],
            [null, ["unknown"]],
        ]);
    });

    it("orders two rows with the same order by name", () => {
        const tied = [category("pets", "fixed", 0), category("car", "fixed", 0)];
        const rows = [{ categoryId: "pets" }, { categoryId: "car" }];
        expect(ids(groupCategories(rows, tied, groups))).toEqual([["fixed", ["car", "pets"]]]);
    });
});
