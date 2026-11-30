import { describe, expect, it } from "vitest";
import type { BudgetTarget, Category } from "../../types";
import {
    type AllocDraft,
    type AllocRow,
    buildRows,
    INITIAL_ALLOCATION,
    isChange,
    monthKind,
    newAmount,
    planSave,
    totals,
    undoKind,
} from "./allocate.logic";

function category(categoryId: string, active = true): Category {
    return {
        categoryId,
        name: categoryId,
        active,
        createdAt: "",
        updatedAt: "",
        nameHistory: [],
        groupId: "fixed",
        orderInGroup: 0,
    };
}

function target(categoryId: string, carriedAmount: number, fields: Partial<BudgetTarget> = {}): BudgetTarget {
    return { yearMonth: "2026-11", categoryId, carriedAmount, ...fields };
}

function row(categoryId: string, carried: number, fields: Partial<AllocRow> = {}): AllocRow {
    return { categoryId, name: categoryId, active: true, hasRow: true, carried, ...fields };
}

function amount(value: number, scope: "FORWARD" | "THIS_MONTH" = "FORWARD", clearLater = false): AllocDraft {
    return { kind: "amount", amount: value, scope, explanation: " New plan ", clearLater };
}

const CATEGORIES = [category("groceries"), category("rent"), category("gifts", false), category("pets")];

describe("monthKind", () => {
    it("tells a past, a current, and a future month apart", () => {
        expect(monthKind("2026-10", "2026-11")).toBe("past");
        expect(monthKind("2026-11", "2026-11")).toBe("current");
        expect(monthKind("2026-12", "2026-11")).toBe("future");
    });
});

describe("buildRows", () => {
    it("lists each active category in a future month, with $0 when it stores nothing", () => {
        const rows = buildRows("future", CATEGORIES, [target("rent", 100, { inherited: false })], []);
        expect(rows.map((r) => [r.categoryId, r.carried, r.inherited])).toEqual([
            ["groceries", 0, undefined],
            ["rent", 100, false],
            ["pets", 0, undefined],
        ]);
    });

    it("lists only the stored rows of a dense month, so a newer category is not there", () => {
        const rows = buildRows("past", CATEGORIES, [target("rent", 100), target("gifts", 20)], []);
        expect(rows.map((r) => r.categoryId)).toEqual(["rent", "gifts"]);
        expect(rows[1].active).toBe(false);
    });

    it("adds a category with a transaction and no row to a dense month, with no amount", () => {
        const rows = buildRows("current", CATEGORIES, [target("rent", 100)], ["rent", "pets"]);
        expect(rows.map((r) => [r.categoryId, r.hasRow])).toEqual([
            ["rent", true],
            ["pets", false],
        ]);
    });
});

describe("changes and totals", () => {
    it("counts a new amount equal to the current amount as no change", () => {
        expect(isChange(row("rent", 100), amount(100))).toBe(false);
        expect(isChange(row("rent", 100, { pinned: 50 }), amount(100))).toBe(true);
        expect(isChange(row("pets", 0, { hasRow: false }), amount(0))).toBe(false);
    });

    it("gives the amount after the save", () => {
        expect(newAmount(row("rent", 100), amount(150))).toBe(150);
        expect(newAmount(row("rent", 100, { pinned: 50 }), { kind: "undo", explanation: "x" })).toBe(100);
        expect(newAmount(row("rent", 100), undefined)).toBe(100);
    });

    it("totals only the active rows, now and after the save", () => {
        const rows = [row("rent", 100), row("groceries", 50, { pinned: 70 }), row("gifts", 20, { active: false })];
        const drafts = new Map([["rent", amount(130)]]);
        expect(totals(rows, drafts)).toEqual({ now: 170, next: 200 });
    });

    it("offers an undo for a pinned amount, and for an own carried amount only in a future month", () => {
        expect(undoKind(row("rent", 100, { pinned: 50 }), "past")).toBe("pin");
        expect(undoKind(row("rent", 100, { inherited: false }), "future")).toBe("carried");
        expect(undoKind(row("rent", 100, { inherited: false }), "current")).toBeNull();
        expect(undoKind(row("rent", 100), "future")).toBeNull();
    });
});

describe("planSave", () => {
    const base = { month: "2026-11", override: false, later: [] };

    it("sends no step when nothing changes", () => {
        expect(planSave({ ...base, kind: "current", rows: [row("rent", 100)], drafts: new Map() })).toEqual([]);
    });

    it("writes the whole of a dense month, with an explanation only on the changed row", () => {
        const rows = [
            row("rent", 100),
            row("groceries", 50),
            row("gifts", 20, { active: false }),
            row("pets", 0, { hasRow: false }),
        ];
        const steps = planSave({ ...base, kind: "current", rows, drafts: new Map([["rent", amount(150)]]) });
        expect(steps).toEqual([
            {
                kind: "replace",
                month: "2026-11",
                override: false,
                settles: ["rent"],
                targets: [
                    { categoryId: "rent", carriedAmount: 150, pinnedAmount: null, explanation: "New plan" },
                    { categoryId: "groceries", carriedAmount: 50 },
                    { categoryId: "gifts", carriedAmount: 20 },
                    { categoryId: "pets", carriedAmount: 0, explanation: INITIAL_ALLOCATION },
                ],
            },
        ]);
    });

    it("sets only the pinned amount for 'This month only' in a dense month, and passes the override", () => {
        const steps = planSave({
            ...base,
            kind: "past",
            override: true,
            rows: [row("rent", 100)],
            drafts: new Map([["rent", amount(80, "THIS_MONTH")]]),
        });
        expect(steps[0]).toMatchObject({
            kind: "replace",
            override: true,
            targets: [{ categoryId: "rent", carriedAmount: 100, pinnedAmount: 80, explanation: "New plan" }],
        });
    });

    it("gives a category with a transaction and no row the explanation of the user when it changes", () => {
        const steps = planSave({
            ...base,
            kind: "current",
            rows: [row("pets", 0, { hasRow: false })],
            drafts: new Map([["pets", amount(40)]]),
        });
        expect(steps[0].targets).toEqual([
            { categoryId: "pets", carriedAmount: 40, pinnedAmount: null, explanation: "New plan" },
        ]);
    });

    it("sends only the changed rows of a future month, for each scope", () => {
        const steps = planSave({
            ...base,
            month: "2026-12",
            kind: "future",
            rows: [row("rent", 100), row("groceries", 50), row("pets", 0)],
            drafts: new Map<string, AllocDraft>([
                ["rent", amount(150)],
                ["groceries", amount(70, "THIS_MONTH")],
            ]),
        });
        expect(steps).toEqual([
            {
                kind: "update",
                month: "2026-12",
                settles: ["rent", "groceries"],
                targets: [
                    { categoryId: "rent", carriedAmount: 150, pinnedAmount: null, explanation: "New plan" },
                    { categoryId: "groceries", pinnedAmount: 70, explanation: "New plan" },
                ],
            },
        ]);
    });

    it("undoes a pinned amount, and the own carried amount of a future month", () => {
        const undo: AllocDraft = { kind: "undo", explanation: "Undo the change of rent" };
        const future = planSave({
            ...base,
            month: "2026-12",
            kind: "future",
            rows: [row("rent", 100, { pinned: 50 }), row("groceries", 60, { inherited: false })],
            drafts: new Map([
                ["rent", undo],
                ["groceries", undo],
            ]),
        });
        expect(future[0].targets).toEqual([
            { categoryId: "rent", pinnedAmount: null, explanation: "Undo the change of rent" },
            { categoryId: "groceries", carriedAmount: null, explanation: "Undo the change of rent" },
        ]);

        const dense = planSave({
            ...base,
            kind: "current",
            rows: [row("rent", 100, { pinned: 50 })],
            drafts: new Map([["rent", undo]]),
        });
        expect(dense[0].targets).toEqual([
            { categoryId: "rent", carriedAmount: 100, pinnedAmount: null, explanation: "Undo the change of rent" },
        ]);
    });

    it("adds one clear step for each later month, and settles the row with the last one", () => {
        const later = [
            { categoryId: "rent", yearMonth: "2027-03", carriedAmount: 90 },
            { categoryId: "rent", yearMonth: "2027-01", carriedAmount: 80 },
            { categoryId: "groceries", yearMonth: "2027-02", carriedAmount: 10 },
        ];
        const steps = planSave({
            ...base,
            kind: "current",
            later,
            rows: [row("rent", 100), row("groceries", 50)],
            drafts: new Map<string, AllocDraft>([
                ["rent", amount(150, "FORWARD", true)],
                ["groceries", amount(70, "FORWARD", false)],
            ]),
        });
        expect(steps.map((s) => [s.kind, s.month, s.settles])).toEqual([
            ["replace", "2026-11", ["groceries"]],
            ["update", "2027-01", []],
            ["update", "2027-03", ["rent"]],
        ]);
        expect(steps[1].targets).toEqual([{ categoryId: "rent", carriedAmount: null, explanation: "New plan" }]);
    });

    it("never clears later months from a past month", () => {
        const steps = planSave({
            ...base,
            month: "2026-10",
            kind: "past",
            later: [{ categoryId: "rent", yearMonth: "2027-01", carriedAmount: 80 }],
            rows: [row("rent", 100)],
            drafts: new Map([["rent", amount(150, "FORWARD", true)]]),
        });
        expect(steps).toHaveLength(1);
    });
});
