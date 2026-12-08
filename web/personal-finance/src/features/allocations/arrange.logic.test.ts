import { describe, expect, it } from "vitest";
import type { Category, CategoryGroup } from "../../types";
import {
    arrangeDirty,
    categoriesOf,
    CLOSED_UI,
    deleteGroupText,
    groupVisible,
    moveCategory,
    moveGroup,
    nameTaken,
    sortGroups,
} from "./arrange.logic";

function group(groupId: string, order: number, system = false): CategoryGroup {
    return { groupId, name: groupId, order, createdAt: "", updatedAt: "", system };
}

function category(categoryId: string, groupId: string, orderInGroup: number, active = true): Category {
    return {
        categoryId,
        name: categoryId,
        active,
        createdAt: "",
        updatedAt: "",
        nameHistory: [],
        groupId,
        orderInGroup,
    };
}

const GROUPS = [group("variable", 1), group("unassigned", 0, true), group("fixed", 0), group("semi", 2)];
const CATEGORIES = [
    category("rent", "fixed", 0),
    category("phone", "fixed", 1, false),
    category("power", "fixed", 2),
    category("old", "unassigned", 0, false),
];

describe("groups", () => {
    it("puts a system group last", () => {
        expect(sortGroups(GROUPS).map((g) => g.groupId)).toEqual(["fixed", "variable", "semi", "unassigned"]);
    });

    it("shows a system group only with 'Show deactivated', or when it has an active category", () => {
        const unassigned = GROUPS[1];
        expect(groupVisible(unassigned, CATEGORIES, false)).toBe(false);
        expect(groupVisible(unassigned, CATEGORIES, true)).toBe(true);
        expect(groupVisible(unassigned, [category("x", "unassigned", 0)], false)).toBe(true);
        expect(groupVisible(GROUPS[0], [], false)).toBe(true);
    });

    it("moves a group, and leaves the system group out of the list", () => {
        expect(moveGroup(GROUPS, "variable", -1)).toEqual(["variable", "fixed", "semi"]);
        expect(moveGroup(GROUPS, "semi", 1)).toEqual(["fixed", "variable", "semi"]);
    });
});

describe("categories", () => {
    it("lists the categories of a group in order, with the inactive ones", () => {
        expect(categoriesOf("fixed", CATEGORIES).map((c) => c.categoryId)).toEqual(["rent", "phone", "power"]);
    });

    it("moves past a hidden inactive category, and keeps it in the list", () => {
        const inGroup = categoriesOf("fixed", CATEGORIES);
        expect(moveCategory(inGroup, ["rent", "power"], "power", -1)).toEqual(["power", "phone", "rent"]);
        expect(moveCategory(inGroup, ["rent", "phone", "power"], "power", -1)).toEqual(["rent", "power", "phone"]);
        expect(moveCategory(inGroup, ["rent", "power"], "rent", -1)).toEqual(["rent", "phone", "power"]);
    });
});

describe("names", () => {
    const items = [
        { id: "a", name: "Groceries" },
        { id: "b", name: "Rent" },
    ];

    it("finds a taken name with no regard to case or white space", () => {
        expect(nameTaken("  groceries ", items)).toBe(true);
        expect(nameTaken("Pets", items)).toBe(false);
        expect(nameTaken("", items)).toBe(false);
    });

    it("ignores the item that is renamed", () => {
        expect(nameTaken("GROCERIES", items, "a")).toBe(false);
    });
});

describe("deleteGroupText", () => {
    it("tells where the inactive categories go", () => {
        expect(deleteGroupText(GROUPS[2], CATEGORIES)).toBe(
            "Delete fixed? Its 1 deactivated category moves to Unassigned.",
        );
        expect(deleteGroupText(GROUPS[3], CATEGORIES)).toBe("Delete semi? It has no categories.");
    });
});

describe("arrangeDirty", () => {
    it("is true for an open rename or a form with text or an amount", () => {
        expect(arrangeDirty(CLOSED_UI)).toBe(false);
        expect(arrangeDirty({ ...CLOSED_UI, newGroup: "  " })).toBe(false);
        expect(arrangeDirty({ ...CLOSED_UI, newGroup: "Savings" })).toBe(true);
        expect(arrangeDirty({ ...CLOSED_UI, newCategory: { name: "", groupId: "fixed", amount: null } })).toBe(false);
        expect(arrangeDirty({ ...CLOSED_UI, newCategory: { name: "", groupId: "fixed", amount: 5 } })).toBe(true);
        expect(arrangeDirty({ ...CLOSED_UI, rename: { kind: "group", id: "fixed", name: "fixed" } })).toBe(true);
    });
});
