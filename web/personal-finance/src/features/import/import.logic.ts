import { formatDayShort, formatMoney } from "../../format";
import {
    type Account,
    type BudgetTreatment,
    type ParsedTransaction,
    REVIEW_REASON_LABELS,
    type ReviewReason,
    type RowValidation,
    type RowValidationIssue,
    type Transaction,
    type UploadResult,
} from "../../types";

/** The rows of a table on one page. */
export const PAGE_SIZE = 6;

/** The text of the 400 from the upload for a file with no rows. It is `NO_ROWS_MESSAGE` of the backend. */
export const NO_ROWS_MESSAGE = "The file has no transactions";

/** The flags of a row, in the order that decides which one shows. A row shows only its first flag. */
export type FlagKind =
    | "lockedMonth"
    | "needsCategory"
    | "transferMatch"
    | "manyPairs"
    | "noPairFound"
    | "unknownDirection"
    | "llmGuess";

/** One row of the upload, with the edits of the user. */
export interface ImportRow {
    /** The index of the row in the upload. */
    index: number;
    transaction: ParsedTransaction;
    budgetTreatment: BudgetTreatment;
    /** The categoryId, or "" for none. */
    categoryId: string;
    note: string;
    issues: RowValidationIssue[];
    review: ReviewReason[];
    /** The flags that the user accepted. */
    accepted: FlagKind[];
    removed: boolean;
}

/** The saved transaction that a transfer match names, for the detail line. */
export interface PairInfo {
    date: string;
    description: string;
    amount: number;
    accountName?: string;
}

export interface Flag {
    kind: FlagKind;
    title: string;
    detail?: string;
    /** False for a locked month: the user can only remove the row. */
    canAccept: boolean;
}

export type TableKey = "review" | "budget" | "other" | "already" | "removed";

/** Make the rows of the review from the response of the upload. */
export function rowsFromUpload(result: UploadResult): ImportRow[] {
    const byIndex = new Map(result.validations.map((v) => [v.index, v]));
    return result.transactions.map((transaction, index) => ({
        index,
        transaction,
        budgetTreatment: transaction.budgetTreatment,
        categoryId: transaction.budgetTreatment === "SKIP" ? "" : transaction.categoryId,
        note: "",
        issues: byIndex.get(index)?.issues ?? [],
        review: byIndex.get(index)?.review ?? [],
        accepted: [],
        removed: false,
    }));
}

/** The key of a saved transaction: its month and its sortId. */
export function pairKey(yearMonth: string, sortId: string): string {
    return `${yearMonth}#${sortId}`;
}

/** The months that the transfer matches of the rows name. */
export function pairMonths(rows: readonly ImportRow[]): string[] {
    const months = new Set<string>();
    for (const row of rows) {
        if (row.transaction.pairWith) months.add(row.transaction.pairWith.yearMonth);
    }
    return [...months].sort();
}

/** The saved transactions by `pairKey`, with the name of the account of each one. */
export function pairInfoMap(transactions: readonly Transaction[], accounts: readonly Account[]): Map<string, PairInfo> {
    const names = new Map(accounts.map((a) => [a.accountId, a.name]));
    return new Map(
        transactions.map((t) => [
            pairKey(t.yearMonth, t.sortId),
            {
                date: t.transactionDate,
                description: t.description,
                amount: t.amount,
                accountName: t.accountId ? names.get(t.accountId) : undefined,
            },
        ]),
    );
}

/** The amount as the Import tables show it: spending with a minus sign, money in with a plus sign. */
export function importAmountText(amount: number): string {
    return formatMoney(-amount, { sign: "always" });
}

function pairDetail(row: ImportRow, pairs: ReadonlyMap<string, PairInfo>): string {
    const pair = row.transaction.pairWith;
    const info = pair ? pairs.get(pairKey(pair.yearMonth, pair.sortId)) : undefined;
    if (!info) return "Looks like the other side of a saved transfer.";
    const parts = [formatDayShort(info.date), info.description, importAmountText(info.amount)].join(" · ");
    const account = info.accountName ? ` in ${info.accountName}` : "";
    return `Looks like the other side of ${parts}${account}.`;
}

function needsCategory(row: ImportRow): boolean {
    return row.budgetTreatment === "BUDGET_IMPACTING" && row.categoryId === "";
}

/**
 * The flag of a row, or null when the row has none. The first flag in the order of `FlagKind` that
 * applies, and that the user did not accept, shows. A Budget row with no category always gets a flag.
 */
export function flagOf(row: ImportRow, overrideOn: boolean, pairs: ReadonlyMap<string, PairInfo>): Flag | null {
    const open = (kind: FlagKind) => !row.accepted.includes(kind);
    if (row.issues.includes("locked_month") && !overrideOn) {
        const detail = "This row is in a locked month.";
        return { kind: "lockedMonth", title: "Locked month", detail, canAccept: false };
    }
    if (row.issues.includes("missing_category") && open("needsCategory")) {
        const detail = "No category could be suggested. Pick one, or change the type.";
        return { kind: "needsCategory", title: "Needs a category", detail, canAccept: true };
    }
    if (needsCategory(row)) {
        const detail = "A Budget transaction needs a category.";
        return { kind: "needsCategory", title: "Needs a category", detail, canAccept: true };
    }
    if (row.transaction.pairWith && open("transferMatch")) {
        return { kind: "transferMatch", title: "Transfer match", detail: pairDetail(row, pairs), canAccept: true };
    }
    if (row.review.includes("many_pairs") && open("manyPairs")) {
        return { kind: "manyPairs", title: REVIEW_REASON_LABELS.many_pairs, canAccept: true };
    }
    if (row.review.includes("no_pair_found") && open("noPairFound")) {
        return { kind: "noPairFound", title: REVIEW_REASON_LABELS.no_pair_found, canAccept: true };
    }
    if (row.review.includes("unknown_direction") && open("unknownDirection")) {
        const detail = "Marked Skip because the direction is unclear. Check it isn't spending or a refund.";
        return { kind: "unknownDirection", title: REVIEW_REASON_LABELS.unknown_direction, detail, canAccept: true };
    }
    if (row.review.includes("llm_guess") && open("llmGuess")) {
        const detail = "Category is a guess from the description.";
        return { kind: "llmGuess", title: REVIEW_REASON_LABELS.llm_guess, detail, canAccept: true };
    }
    return null;
}

/** True when "Accept" is disabled: a Budget row needs a category first. */
export function acceptBlocked(row: ImportRow): boolean {
    return needsCategory(row);
}

/** Put each row in its table. The rows keep the order of the file. */
export function tablesOf(
    rows: readonly ImportRow[],
    overrideOn: boolean,
    pairs: ReadonlyMap<string, PairInfo>,
): Record<TableKey, ImportRow[]> {
    const tables: Record<TableKey, ImportRow[]> = { review: [], budget: [], other: [], already: [], removed: [] };
    for (const row of rows) {
        if (row.transaction.duplicate) tables.already.push(row);
        else if (row.removed) tables.removed.push(row);
        else if (flagOf(row, overrideOn, pairs)) tables.review.push(row);
        else if (row.budgetTreatment === "BUDGET_IMPACTING") tables.budget.push(row);
        else tables.other.push(row);
    }
    return tables;
}

/** The rows that the commit sends: each row that is not a duplicate and not removed. */
export function commitRowsOf(rows: readonly ImportRow[]): ImportRow[] {
    return rows.filter((row) => !row.transaction.duplicate && !row.removed);
}

/** The body rows of the commit, in the order of `rows`. A Skip row sends no category. */
export function commitBody(rows: readonly ImportRow[]) {
    return rows.map((row) => {
        const note = row.note.trim();
        return {
            transactionDate: row.transaction.transactionDate,
            description: row.transaction.description,
            amount: row.transaction.amount,
            budgetTreatment: row.budgetTreatment,
            ...(row.budgetTreatment !== "SKIP" && row.categoryId ? { categoryId: row.categoryId } : {}),
            accountId: row.transaction.accountId,
            ...(note ? { note } : {}),
            fingerprint: row.transaction.fingerprint,
        };
    });
}

export interface CommitState {
    /** The number of rows that the commit sends. */
    count: number;
    /** The status line of the commit bar. */
    status: string;
    disabled: boolean;
}

function rowsText(count: number): string {
    return count === 1 ? "1 row" : `${count} rows`;
}

/** The count, the status line, and the state of the commit button. */
export function commitState(tables: Record<TableKey, ImportRow[]>, rows: readonly ImportRow[]): CommitState {
    const sent = commitRowsOf(rows);
    const reviewCount = tables.review.length;
    const noCategory = sent.filter(needsCategory).length;
    let status = "Ready to commit";
    if (reviewCount > 0) status = `${rowsText(reviewCount)} left in For review.`;
    else if (noCategory > 0) {
        status = `${rowsText(noCategory)} ${noCategory === 1 ? "needs" : "need"} a category before you can commit.`;
    }
    return { count: sent.length, status, disabled: reviewCount > 0 || noCategory > 0 || sent.length === 0 };
}

/**
 * Apply the issues of a 409 from the commit. Each validation uses the index of a row in the sent list,
 * so `sent` maps it back to the row. Each sent row gets its new issues. The accepted flags stay, but a
 * new `missing_category` issue shows again.
 */
export function applyCommitValidations(
    rows: readonly ImportRow[],
    sent: readonly ImportRow[],
    validations: readonly RowValidation[],
): ImportRow[] {
    const issuesByRow = new Map<number, RowValidationIssue[]>(sent.map((row) => [row.index, []]));
    for (const validation of validations) {
        const row = sent[validation.index];
        if (row) issuesByRow.set(row.index, validation.issues);
    }
    return rows.map((row) => {
        const issues = issuesByRow.get(row.index);
        if (issues === undefined) return row;
        const accepted = issues.includes("missing_category")
            ? row.accepted.filter((kind) => kind !== "needsCategory")
            : row.accepted;
        return { ...row, issues, accepted };
    });
}

/** A change of the fields that the user can edit. */
export type RowChange = Partial<Pick<ImportRow, "budgetTreatment" | "categoryId" | "note">>;

/** Change one row. A change to Skip clears the category, because a Skip row has none. */
export function updateRow(row: ImportRow, change: RowChange): ImportRow {
    const next = { ...row, ...change };
    if (next.budgetTreatment === "SKIP") next.categoryId = "";
    return next;
}

/** Accept the flag that shows on a row. */
export function acceptFlag(row: ImportRow, kind: FlagKind): ImportRow {
    return { ...row, accepted: [...row.accepted, kind] };
}

/** Put a removed row back. It gets its flags again. */
export function restoreRow(row: ImportRow): ImportRow {
    return { ...row, removed: false, accepted: [] };
}

/** The first and the last date of the rows, such as "Oct 3 – Oct 30, 2026". */
export function dateRangeText(rows: readonly ImportRow[]): string {
    const dates = rows.map((row) => row.transaction.transactionDate).sort();
    if (dates.length === 0) return "—";
    const first = dates[0];
    const last = dates[dates.length - 1];
    const withYear = (date: string) => `${formatDayShort(date)}, ${date.slice(0, 4)}`;
    if (first === last) return withYear(first);
    if (first.slice(0, 4) === last.slice(0, 4)) return `${formatDayShort(first)} – ${withYear(last)}`;
    return `${withYear(first)} – ${withYear(last)}`;
}

/** The month of the newest row, for "View transactions". */
export function newestMonth(rows: readonly ImportRow[]): string | null {
    const dates = rows.map((row) => row.transaction.transactionDate).sort();
    return dates.length > 0 ? dates[dates.length - 1].slice(0, 7) : null;
}

/** The month of the first row with a locked month, for the banner. */
export function firstLockedMonth(rows: readonly ImportRow[]): string | null {
    const row = commitRowsOf(rows).find((r) => r.issues.includes("locked_month"));
    return row ? row.transaction.transactionDate.slice(0, 7) : null;
}

/** True when the user changed the review: an edit, a removed row, or an accepted flag. */
export function reviewEdited(rows: readonly ImportRow[]): boolean {
    return rows.some(
        (row) =>
            row.removed ||
            row.accepted.length > 0 ||
            row.note !== "" ||
            row.budgetTreatment !== row.transaction.budgetTreatment ||
            row.categoryId !== (row.transaction.budgetTreatment === "SKIP" ? "" : row.transaction.categoryId),
    );
}
