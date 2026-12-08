import { describe, expect, it } from "vitest";
import type { Account, ParsedTransaction, Transaction, UploadResult } from "../../types";
import {
    acceptBlocked,
    acceptFlag,
    applyCommitValidations,
    commitBody,
    commitRowsOf,
    commitState,
    dateRangeText,
    firstLockedMonth,
    flagOf,
    type ImportRow,
    importAmountText,
    newestMonth,
    type PairInfo,
    pairInfoMap,
    pairKey,
    pairMonths,
    restoreRow,
    reviewEdited,
    rowsFromUpload,
    tablesOf,
    updateRow,
} from "./import.logic";

const NO_PAIRS = new Map<string, PairInfo>();

function parsed(fields: Partial<ParsedTransaction> = {}): ParsedTransaction {
    return {
        transactionDate: "2026-10-12",
        description: "NEIGHBORHOOD MKT",
        amount: 12_500_000,
        categoryId: "groceries",
        categoryName: "Groceries",
        accountId: "card",
        budgetTreatment: "BUDGET_IMPACTING",
        suggestedBy: "LLM",
        pairWith: null,
        fingerprint: "f0",
        duplicate: false,
        ...fields,
    };
}

function row(fields: Partial<ImportRow> = {}, transaction: Partial<ParsedTransaction> = {}): ImportRow {
    const t = parsed(transaction);
    return {
        index: 0,
        transaction: t,
        budgetTreatment: t.budgetTreatment,
        categoryId: t.categoryId,
        note: "",
        issues: [],
        review: [],
        accepted: [],
        removed: false,
        ...fields,
    };
}

describe("rowsFromUpload", () => {
    it("joins the validations to the rows by index, and clears the category of a Skip row", () => {
        const result: UploadResult = {
            accountId: "card",
            signCheck: { llmInverted: false, locallyFlipped: false, userFlipped: false },
            columnMapping: { date: "Date", description: "Description", amount: "Amount" },
            transactions: [parsed(), parsed({ budgetTreatment: "SKIP", categoryId: "groceries", fingerprint: "f1" })],
            validations: [{ index: 1, issues: ["locked_month"], review: ["unknown_direction"] }],
        };
        const rows = rowsFromUpload(result);
        expect(rows.map((r) => r.index)).toEqual([0, 1]);
        expect(rows[0].issues).toEqual([]);
        expect(rows[1].issues).toEqual(["locked_month"]);
        expect(rows[1].review).toEqual(["unknown_direction"]);
        expect(rows[1].categoryId).toBe("");
    });
});

describe("flagOf", () => {
    it("gives no flag to a row with nothing to check", () => {
        expect(flagOf(row(), false, NO_PAIRS)).toBeNull();
    });

    it("flags a locked month, which only Remove can handle, and the override hides it", () => {
        const locked = row({ issues: ["locked_month"], review: ["llm_guess"] });
        expect(flagOf(locked, false, NO_PAIRS)).toMatchObject({ kind: "lockedMonth", canAccept: false });
        expect(flagOf(locked, true, NO_PAIRS)?.kind).toBe("llmGuess");
    });

    it("flags a missing category from the server until the user accepts it", () => {
        const missing = row({ issues: ["missing_category"] });
        expect(flagOf(missing, false, NO_PAIRS)).toMatchObject({
            kind: "needsCategory",
            detail: "No category could be suggested. Pick one, or change the type.",
        });
        expect(flagOf(acceptFlag(missing, "needsCategory"), false, NO_PAIRS)).toBeNull();
    });

    it("always flags a Budget row with no category", () => {
        const noCategory = row({ categoryId: "", accepted: ["needsCategory"] });
        expect(flagOf(noCategory, false, NO_PAIRS)).toMatchObject({
            kind: "needsCategory",
            detail: "A Budget transaction needs a category.",
        });
        expect(flagOf(row({ categoryId: "", budgetTreatment: "OFF_BUDGET" }), false, NO_PAIRS)).toBeNull();
    });

    it("names the saved transaction of a transfer match", () => {
        const match = row({}, { pairWith: { yearMonth: "2026-10", sortId: "s1" }, budgetTreatment: "SKIP" });
        const pairs = new Map([
            [
                pairKey("2026-10", "s1"),
                { date: "2026-10-24", description: "Card payment", amount: 1_904_220_000, accountName: "Bills" },
            ],
        ]);
        expect(flagOf(match, false, pairs)?.detail).toBe(
            "Looks like the other side of Oct 24 · Card payment · −$1,904.22 in Bills.",
        );
        expect(flagOf(match, false, NO_PAIRS)?.detail).toBe("Looks like the other side of a saved transfer.");
    });

    it("shows the flags in order, and the next one after an accept", () => {
        let r = row({ review: ["llm_guess", "unknown_direction", "no_pair_found", "many_pairs"] });
        const kinds: string[] = [];
        for (let flag = flagOf(r, false, NO_PAIRS); flag; flag = flagOf(r, false, NO_PAIRS)) {
            kinds.push(flag.kind);
            r = acceptFlag(r, flag.kind);
        }
        expect(kinds).toEqual(["manyPairs", "noPairFound", "unknownDirection", "llmGuess"]);
    });

    it("gives the texts of the review reasons", () => {
        const noPair = flagOf(row({ review: ["no_pair_found"] }), false, NO_PAIRS);
        expect(noPair?.title).toBe("Transfer? No other side found");
        expect(noPair?.detail).toBeUndefined();
        expect(flagOf(row({ review: ["llm_guess"] }), false, NO_PAIRS)).toMatchObject({
            title: "Guess — please check",
            detail: "Category is a guess from the description.",
        });
        expect(flagOf(row({ review: ["unknown_direction"] }), false, NO_PAIRS)?.detail).toBe(
            "Marked Skip because the direction is unclear. Check it isn't spending or a refund.",
        );
    });
});

describe("acceptBlocked", () => {
    it("blocks Accept only for a Budget row with no category", () => {
        expect(acceptBlocked(row({ categoryId: "" }))).toBe(true);
        expect(acceptBlocked(row({ categoryId: "", budgetTreatment: "SKIP" }))).toBe(false);
        expect(acceptBlocked(row())).toBe(false);
    });
});

describe("tablesOf", () => {
    it("puts each row in one table, in the order of the file", () => {
        const rows = [
            row({ index: 0 }),
            row({ index: 1, review: ["llm_guess"] }),
            row({ index: 2, budgetTreatment: "SKIP", categoryId: "" }),
            row({ index: 3 }, { duplicate: true }),
            row({ index: 4, removed: true, review: ["llm_guess"] }),
            row({ index: 5, budgetTreatment: "OFF_BUDGET" }),
            row({ index: 6 }),
        ];
        const tables = tablesOf(rows, false, NO_PAIRS);
        const indexes = (key: keyof typeof tables) => tables[key].map((r) => r.index);
        expect(indexes("review")).toEqual([1]);
        expect(indexes("budget")).toEqual([0, 6]);
        expect(indexes("other")).toEqual([2, 5]);
        expect(indexes("already")).toEqual([3]);
        expect(indexes("removed")).toEqual([4]);
    });
});

describe("commitState", () => {
    const state = (rows: ImportRow[]) => commitState(tablesOf(rows, false, NO_PAIRS), rows);

    it("counts the rows to send, and leaves out duplicates and removed rows", () => {
        const rows = [row(), row({ index: 1, removed: true }), row({ index: 2 }, { duplicate: true })];
        expect(state(rows)).toEqual({ count: 1, status: "Ready to commit", disabled: false });
    });

    it("waits while For review has rows", () => {
        expect(state([row({ review: ["llm_guess"] })])).toMatchObject({
            status: "1 row left in For review.",
            disabled: true,
        });
        const two = [row({ review: ["llm_guess"] }), row({ index: 1, categoryId: "" })];
        expect(state(two).status).toBe("2 rows left in For review.");
    });

    it("is disabled with no row to send", () => {
        expect(state([row({ removed: true })]).disabled).toBe(true);
    });
});

describe("commitBody", () => {
    it("sends the edits, no category for a Skip row, and a trimmed note", () => {
        const rows = [
            row({ note: "  work trip " }),
            row({ budgetTreatment: "SKIP", categoryId: "" }, { fingerprint: "f1" }),
        ];
        expect(commitBody(rows)).toEqual([
            {
                transactionDate: "2026-10-12",
                description: "NEIGHBORHOOD MKT",
                amount: 12_500_000,
                budgetTreatment: "BUDGET_IMPACTING",
                categoryId: "groceries",
                accountId: "card",
                note: "work trip",
                fingerprint: "f0",
            },
            {
                transactionDate: "2026-10-12",
                description: "NEIGHBORHOOD MKT",
                amount: 12_500_000,
                budgetTreatment: "SKIP",
                accountId: "card",
                fingerprint: "f1",
            },
        ]);
    });
});

describe("applyCommitValidations", () => {
    it("maps each index of the sent list back to its row", () => {
        const rows = [
            row({ index: 0, removed: true }),
            row({ index: 1, accepted: ["llmGuess", "needsCategory"], issues: ["missing_category"] }),
            row({ index: 2 }, { duplicate: true }),
            row({ index: 3, issues: ["locked_month"] }),
        ];
        const sent = commitRowsOf(rows);
        expect(sent.map((r) => r.index)).toEqual([1, 3]);
        const next = applyCommitValidations(rows, sent, [
            { index: 0, issues: ["missing_category"], review: [] },
            { index: 1, issues: [], review: [] },
        ]);
        expect(next[0]).toBe(rows[0]);
        expect(next[1].issues).toEqual(["missing_category"]);
        expect(next[1].accepted).toEqual(["llmGuess"]);
        expect(next[2]).toBe(rows[2]);
        expect(next[3].issues).toEqual([]);
    });
});

describe("row changes", () => {
    it("clears the category for a change to Skip", () => {
        expect(updateRow(row(), { budgetTreatment: "SKIP" }).categoryId).toBe("");
        expect(updateRow(row(), { budgetTreatment: "OFF_BUDGET" }).categoryId).toBe("groceries");
    });

    it("gives a restored row its flags again", () => {
        const restored = restoreRow(row({ removed: true, accepted: ["llmGuess"], review: ["llm_guess"] }));
        expect(restored.removed).toBe(false);
        expect(flagOf(restored, false, NO_PAIRS)?.kind).toBe("llmGuess");
    });

    it("knows when the review has edits", () => {
        expect(reviewEdited([row()])).toBe(false);
        expect(reviewEdited([row({ note: "x" })])).toBe(true);
        expect(reviewEdited([row({ removed: true })])).toBe(true);
        expect(reviewEdited([row({ accepted: ["llmGuess"] })])).toBe(true);
        expect(reviewEdited([row({ categoryId: "" })])).toBe(true);
        const skip = row({ budgetTreatment: "SKIP", categoryId: "" }, { budgetTreatment: "SKIP" });
        expect(reviewEdited([skip])).toBe(false);
    });
});

describe("pairs", () => {
    it("lists the months that the pairs name, and maps the saved transactions", () => {
        const rows = [
            row({}, { pairWith: { yearMonth: "2026-10", sortId: "a" } }),
            row({}, { pairWith: { yearMonth: "2026-09", sortId: "b" } }),
            row({}, { pairWith: { yearMonth: "2026-10", sortId: "c" } }),
            row(),
        ];
        expect(pairMonths(rows)).toEqual(["2026-09", "2026-10"]);

        const saved: Transaction = {
            yearMonth: "2026-10",
            sortId: "a",
            transactionDate: "2026-10-24",
            description: "Card payment",
            amount: 5_000_000,
            budgetTreatment: "SKIP",
            accountId: "bills",
            createdAt: "",
        };
        const accounts = [{ accountId: "bills", name: "Bills" } as Account];
        expect(pairInfoMap([saved], accounts).get(pairKey("2026-10", "a"))).toEqual({
            date: "2026-10-24",
            description: "Card payment",
            amount: 5_000_000,
            accountName: "Bills",
        });
    });
});

describe("texts", () => {
    it("shows spending with a minus sign and money in with a plus sign", () => {
        expect(importAmountText(92_450_000)).toBe("−$92.45");
        expect(importAmountText(-24_990_000)).toBe("+$24.99");
    });

    it("gives the range of the dates", () => {
        const dated = (dates: string[]) => dates.map((d) => row({}, { transactionDate: d }));
        expect(dateRangeText(dated(["2026-10-30", "2026-10-03"]))).toBe("Oct 3 – Oct 30, 2026");
        expect(dateRangeText(dated(["2026-01-03", "2025-12-28"]))).toBe("Dec 28, 2025 – Jan 3, 2026");
        expect(dateRangeText(dated(["2026-10-03"]))).toBe("Oct 3, 2026");
        expect(newestMonth(dated(["2026-10-30", "2026-11-02"]))).toBe("2026-11");
    });

    it("finds the first locked month among the rows to send", () => {
        const rows = [
            row({ removed: true, issues: ["locked_month"] }, { transactionDate: "2026-08-01" }),
            row({ issues: ["locked_month"] }, { transactionDate: "2026-09-02" }),
        ];
        expect(firstLockedMonth(rows)).toBe("2026-09");
        expect(firstLockedMonth([row()])).toBeNull();
    });
});
