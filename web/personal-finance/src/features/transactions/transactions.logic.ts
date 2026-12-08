import { addMonths, formatMoney } from "../../format";
import type { BudgetTreatment, Transaction } from "../../types";

// The rules of the Transactions page: the month list, the filters, the sort, and the form. Nothing here
// calls the API.

export const DESCRIPTION_MAX = 500;
export const NOTE_MAX = 200;

/** The months of the month select: 12 months ahead, the current month, and 23 months back, newest first. */
export function monthOptions(currentMonth: string, selected: string): string[] {
    const months: string[] = [];
    for (let step = 12; step >= -23; step--) months.push(addMonths(currentMonth, step));
    if (!months.includes(selected)) months.push(selected);
    return months.sort().reverse();
}

export type TypeFilter = "all" | "BUDGET_IMPACTING" | "OFF_BUDGET";

export interface Filters {
    search: string;
    /** "" for all accounts. */
    accountId: string;
    /** "" for all categories. */
    categoryId: string;
    type: TypeFilter;
    showSkip: boolean;
}

export const NO_FILTERS: Filters = { search: "", accountId: "", categoryId: "", type: "all", showSkip: false };

/** True if the search text is in the description, the note, or the amount. "12.5" finds $12.50. */
export function matchesSearch(transaction: Transaction, search: string): boolean {
    const query = search.trim().toLowerCase();
    if (query === "") return true;
    if (transaction.description.toLowerCase().includes(query)) return true;
    if ((transaction.note ?? "").toLowerCase().includes(query)) return true;
    const digits = query.replace(/[$,\s]/g, "");
    if (digits === "") return false;
    const amount = formatMoney(Math.abs(transaction.amount)).replace(/[$,]/g, "");
    return amount.includes(digits);
}

/** The rows that the filters show. Skip rows show only with "Show Skip", and then for each type. */
export function filterRows(rows: readonly Transaction[], filters: Filters): Transaction[] {
    return rows.filter((t) => {
        if (t.budgetTreatment === "SKIP") {
            if (!filters.showSkip) return false;
        } else if (filters.type !== "all" && t.budgetTreatment !== filters.type) {
            return false;
        }
        if (filters.accountId !== "" && t.accountId !== filters.accountId) return false;
        if (filters.categoryId !== "" && t.categoryId !== filters.categoryId) return false;
        return matchesSearch(t, filters.search);
    });
}

/** True if a filter other than the month is set. */
export function filtersSet(filters: Filters): boolean {
    return (
        filters.search.trim() !== "" || filters.accountId !== "" || filters.categoryId !== "" || filters.type !== "all"
    );
}

/** True if a hidden Skip row matches the other filters. The empty state then says "Skip hidden". */
export function skipHiddenMatches(rows: readonly Transaction[], filters: Filters): boolean {
    return (
        !filters.showSkip && filterRows(rows, { ...filters, showSkip: true }).some((t) => t.budgetTreatment === "SKIP")
    );
}

export type SortKey = "date" | "amount";
export type SortDir = "asc" | "desc";

/** The rows in order of the date or the amount. Two equal rows keep the order of their ids. */
export function sortRows(rows: readonly Transaction[], key: SortKey, dir: SortDir): Transaction[] {
    const sign = dir === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => {
        const by = key === "date" ? a.transactionDate.localeCompare(b.transactionDate) : a.amount - b.amount;
        return sign * (by || a.sortId.localeCompare(b.sortId));
    });
}

/** The fields of the add form and of the edit row. */
export interface TransactionForm {
    /** YYYY-MM-DD, or "". */
    date: string;
    description: string;
    /** The amount spent in millionths. A refund is negative. Null while the box is empty. */
    amount: number | null;
    /** "" for no account. */
    accountId: string;
    type: BudgetTreatment;
    /** "" for no category. */
    categoryId: string;
    note: string;
}

export function emptyForm(date: string): TransactionForm {
    return { date, description: "", amount: null, accountId: "", type: "BUDGET_IMPACTING", categoryId: "", note: "" };
}

export function formOf(transaction: Transaction): TransactionForm {
    return {
        date: transaction.transactionDate,
        description: transaction.description,
        amount: transaction.amount,
        accountId: transaction.accountId ?? "",
        type: transaction.budgetTreatment,
        categoryId: transaction.categoryId ?? "",
        note: transaction.note ?? "",
    };
}

const _DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The problems of the form, in the words of the page. The server refuses the same values. */
export function formProblems(form: TransactionForm): string[] {
    const problems: string[] = [];
    if (!_DATE.test(form.date)) problems.push("Enter a date.");
    if (form.description.trim() === "") problems.push("Enter a description.");
    if (form.description.trim().length > DESCRIPTION_MAX) {
        problems.push(`The description can have at most ${DESCRIPTION_MAX} characters.`);
    }
    if (form.amount === null) problems.push("Enter the amount.");
    if (form.type === "BUDGET_IMPACTING" && form.categoryId === "")
        problems.push("A Budget transaction needs a category.");
    if (form.note.trim().length > NOTE_MAX) problems.push(`The note can have at most ${NOTE_MAX} characters.`);
    return problems;
}

/** The category that the form sends. A Skip row has none. */
function categoryOf(form: TransactionForm): string {
    return form.type === "SKIP" ? "" : form.categoryId;
}

/** The body of a new transaction. */
export function createBody(form: TransactionForm) {
    const category = categoryOf(form);
    const note = form.note.trim();
    return {
        transactionDate: form.date,
        description: form.description.trim(),
        amount: form.amount ?? 0,
        budgetTreatment: form.type,
        ...(category !== "" ? { categoryId: category } : {}),
        ...(form.accountId !== "" ? { accountId: form.accountId } : {}),
        ...(note !== "" ? { note } : {}),
    };
}

export type TransactionUpdates = Partial<
    Pick<
        Transaction,
        "transactionDate" | "description" | "amount" | "budgetTreatment" | "categoryId" | "accountId" | "note"
    >
>;

/** Only the fields that the user changed. An empty string removes a category, an account, or a note. */
export function changedFields(form: TransactionForm, transaction: Transaction): TransactionUpdates {
    const updates: TransactionUpdates = {};
    if (form.date !== transaction.transactionDate) updates.transactionDate = form.date;
    if (form.description.trim() !== transaction.description) updates.description = form.description.trim();
    if (form.amount !== null && form.amount !== transaction.amount) updates.amount = form.amount;
    if (form.type !== transaction.budgetTreatment) updates.budgetTreatment = form.type;
    if (categoryOf(form) !== (transaction.categoryId ?? "")) updates.categoryId = categoryOf(form);
    if (form.accountId !== (transaction.accountId ?? "")) updates.accountId = form.accountId;
    if (form.note.trim() !== (transaction.note ?? "")) updates.note = form.note.trim();
    return updates;
}

/** True if the add form holds anything that the user typed. */
export function addFormDirty(form: TransactionForm): boolean {
    return (
        form.description.trim() !== "" ||
        form.amount !== null ||
        form.accountId !== "" ||
        form.categoryId !== "" ||
        form.note.trim() !== ""
    );
}
