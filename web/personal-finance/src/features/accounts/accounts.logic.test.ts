import { describe, expect, it } from "vitest";
import type { Account } from "../../types";
import {
    accountProblem,
    buildLoanTerms,
    changeAccountType,
    changeCount,
    classText,
    draftOf,
    emptyForm,
    formFromAccount,
    lastFourText,
    loanText,
    moveAccount,
    orderIds,
    parseAccountNumberLastFour,
    savedText,
    saveSteps,
    toggleAssetClass,
    type AccountDraft,
} from "./accounts.logic";

function account(accountId: string, fields: Partial<Account> = {}): Account {
    return {
        accountId,
        name: accountId,
        accountType: "brokerage",
        assetClasses: ["bonds"],
        liability: false,
        active: true,
        sortOrder: 0,
        owners: ["p1"],
        excludedFromNetWorth: false,
        createdAt: "",
        updatedAt: "",
        ...fields,
    };
}

const SERVER = [
    account("a1", { sortOrder: 0 }),
    account("a2", { sortOrder: 1 }),
    account("m1", { accountType: "mortgage", assetClasses: ["debt"], liability: true, sortOrder: 2 }),
    account("c1", { accountType: "checking", assetClasses: ["cash"], active: false, sortOrder: 3 }),
];

function newDraft(key: string, fields: Partial<AccountDraft["form"]> = {}): AccountDraft {
    return {
        key,
        active: true,
        form: { ...emptyForm(), name: key, owners: ["p1"], assetClasses: ["bonds"], ...fields },
    };
}

describe("saveSteps", () => {
    it("has no step when the draft matches the server", () => {
        expect(saveSteps(SERVER, draftOf(SERVER))).toEqual([]);
        expect(changeCount(SERVER, draftOf(SERVER))).toBe(0);
    });

    it("creates, then updates, then changes the state, then reorders", () => {
        const drafts = draftOf(SERVER).map((d) => {
            if (d.key === "a1") return { ...d, form: { ...d.form, name: "Renamed" } };
            if (d.key === "c1") return { ...d, active: true };
            return d;
        });
        const steps = saveSteps(SERVER, [newDraft("new-1"), ...drafts]);
        expect(steps.map((s) => s.kind)).toEqual(["create", "update", "reactivate", "reorder"]);
        expect(steps[1]).toEqual({ kind: "update", accountId: "a1", body: { name: "Renamed" } });
    });

    it("sends the budget fields of a new account in a second request", () => {
        const plain = saveSteps(SERVER, [newDraft("new-1"), ...draftOf(SERVER)])[0];
        expect(plain).toMatchObject({ kind: "create", budgetFields: null });
        const withRole = saveSteps(SERVER, [
            newDraft("new-1", { cashFlowRole: "SPENDING", accountNumberLastFour: "1234, 5678" }),
            ...draftOf(SERVER),
        ])[0];
        expect(withRole).toMatchObject({
            kind: "create",
            budgetFields: { cashFlowRole: "SPENDING", accountNumberLastFour: ["1234", "5678"] },
        });
        expect(withRole.kind === "create" && "cashFlowRole" in withRole.body).toBe(false);
    });

    it("does not create an account again after the create passed, and sends the failed second request as an update", () => {
        // The create passed and the page put the new id in the draft, but the request for the role failed.
        const created = account("n1", { sortOrder: 4 });
        const server = [...SERVER, created];
        const drafts = [
            { ...newDraft("new-1", { name: "n1", cashFlowRole: "SPENDING" }), accountId: "n1" },
            ...draftOf(SERVER),
        ];
        const steps = saveSteps(server, drafts);
        expect(steps.some((s) => s.kind === "create")).toBe(false);
        expect(steps[0]).toEqual({ kind: "update", accountId: "n1", body: { cashFlowRole: "SPENDING" } });
        // The server put the new account last, and the draft has it first, so the order request follows.
        expect(steps[steps.length - 1]).toEqual({ kind: "reorder" });
    });

    it("sends only the changed fields", () => {
        const drafts = draftOf(SERVER).map((d) =>
            d.key === "a2"
                ? { ...d, form: { ...d.form, notes: "  note ", owners: ["p1", "p2"], accountNumberLastFour: "1111" } }
                : d,
        );
        expect(saveSteps(SERVER, drafts)).toEqual([
            {
                kind: "update",
                accountId: "a2",
                body: { notes: "note", owners: ["p1", "p2"], accountNumberLastFour: ["1111"] },
            },
        ]);
    });

    it("deactivates an account", () => {
        const drafts = draftOf(SERVER).map((d) => (d.key === "a2" ? { ...d, active: false } : d));
        expect(saveSteps(SERVER, drafts)).toEqual([{ kind: "deactivate", accountId: "a2" }]);
    });
});

describe("order", () => {
    it("lists the assets, then the liabilities, active and inactive", () => {
        expect(orderIds(draftOf(SERVER))).toEqual(["a1", "a2", "c1", "m1"]);
    });

    it("moves a row past the next visible row of its table, and counts an order change once", () => {
        const drafts = draftOf(SERVER);
        // c1 is inactive and hidden, so a2 moves down past nothing.
        const visible = new Set(["a1", "a2", "m1"]);
        expect(orderIds(moveAccount(drafts, "a2", 1, visible))).toEqual(["a1", "a2", "c1", "m1"]);
        const moved = moveAccount(drafts, "a2", -1, visible);
        expect(orderIds(moved)).toEqual(["a2", "a1", "c1", "m1"]);
        expect(changeCount(SERVER, moved)).toBe(1);
        expect(saveSteps(SERVER, moved)).toEqual([{ kind: "reorder" }]);
    });

    it("moves past a hidden row when it shows", () => {
        const visible = new Set(["a1", "a2", "c1", "m1"]);
        expect(orderIds(moveAccount(draftOf(SERVER), "c1", -1, visible))).toEqual(["a1", "c1", "a2", "m1"]);
    });

    it("does not count a new account in the order change", () => {
        expect(changeCount(SERVER, [newDraft("new-1"), ...draftOf(SERVER)])).toBe(1);
    });
});

describe("accountProblem", () => {
    const all = draftOf(SERVER);
    const problem = (fields: Partial<AccountDraft["form"]>) => accountProblem(newDraft("new-1", fields), all);

    it("checks each field", () => {
        expect(problem({})).toBeNull();
        expect(problem({ name: " " })).toBe("Name is required");
        expect(problem({ name: "A1" })).toBe("An account with that name exists");
        expect(problem({ owners: [] })).toBe("Pick at least one owner");
        expect(problem({ assetClasses: [] })).toBe("Pick at least one asset class");
        expect(problem({ assetClasses: ["target_date"] })).toBe("Pick a target year");
        expect(problem({ accountNumberLastFour: "12a4" })).toBe("Last four must be 4 digits");
        expect(problem({ accountType: "mortgage", assetClasses: ["debt"], loanRatePct: "4" })).toBe(
            "Fill in the rate, the payment, and the payoff month, or none of them",
        );
    });

    it("lets an account keep its own name", () => {
        expect(accountProblem(all[0], all)).toBeNull();
    });
});

describe("form helpers", () => {
    it("reads the last four", () => {
        expect(parseAccountNumberLastFour(" 1234, ,5678 ")).toEqual(["1234", "5678"]);
        expect(() => parseAccountNumberLastFour("123")).toThrow("Last four must be 4 digits");
        expect(lastFourText({ ...emptyForm(), accountNumberLastFour: "1234, 9031" })).toBe("(*1234, *9031)");
    });

    it("builds the loan terms, all or none", () => {
        const form = { ...emptyForm("mortgage"), loanRatePct: "3.125", loanPayment: "1820", loanPayoff: "2044-10" };
        expect(buildLoanTerms(form)).toEqual({
            interestRate: 0.03125,
            monthlyPayment: 1_820_000_000,
            payoffYearMonth: "2044-10",
        });
        expect(loanText(form)).toBe("3.125% · $1,820.00/mo · payoff Oct 2044");
        expect(buildLoanTerms(emptyForm("mortgage"))).toBeNull();
        expect(() => buildLoanTerms({ ...form, loanRatePct: "100" })).toThrow("interest rate");
        expect(buildLoanTerms({ ...emptyForm("checking"), loanRatePct: "3" })).toBeNull();
    });

    it("clears what a new type does not take", () => {
        const form = {
            ...emptyForm("mortgage"),
            loanRatePct: "3",
            loanPayment: "1",
            loanPayoff: "2040-01",
        };
        const checking = changeAccountType(form, "checking");
        expect(checking.assetClasses).toEqual(["cash"]);
        expect(checking.loanRatePct).toBe("");
        const brokerage = changeAccountType(checking, "brokerage");
        expect(brokerage.assetClasses).toEqual([]);
        const targeted = { ...toggleAssetClass(brokerage, "target_date", true), targetYear: 2055 };
        expect(classText(targeted)).toBe("Target Date (2055)");
        expect(toggleAssetClass(targeted, "target_date", false).targetYear).toBeNull();
        expect(changeAccountType(targeted, "savings").targetYear).toBeNull();
    });

    it("reads a stored account into a form", () => {
        const stored = account("m2", {
            accountType: "mortgage",
            loanTerms: { interestRate: 0.04875, monthlyPayment: 2_500_000_000, payoffYearMonth: "2045-06" },
            cashFlowRole: "EXTERNAL",
            accountNumberLastFour: ["1234"],
        });
        expect(formFromAccount(stored)).toMatchObject({
            loanRatePct: "4.875",
            loanPayment: "2500.00",
            loanPayoff: "2045-06",
            cashFlowRole: "EXTERNAL",
            accountNumberLastFour: "1234",
        });
    });

    it("counts the saved changes", () => {
        expect(savedText(1)).toBe("Saved 1 change.");
        expect(savedText(3)).toBe("Saved 3 changes.");
    });
});
