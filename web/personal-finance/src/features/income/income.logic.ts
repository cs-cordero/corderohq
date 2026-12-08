import {
    type ChangeScope,
    type Deduction,
    type DeductionKind,
    type IncomeMonth,
    type IncomeMonthRecurring,
    type IncomeSource,
    PAYMENTS_PER_MONTH,
    type PayFrequency,
    type RecurringIncome,
    type RecurringIncomeChange,
} from "../../types";

// The rules of the recurring incomes on the Income page: the drafts, the problems, the totals, and the one
// save request. Sources and one-time incomes save at once, so they have no rules here. Nothing here calls
// the API.

export const LABEL_MAX = 100;

/** The amounts of one payment: the gross amount and each deduction. */
export interface MoneyValues {
    gross: number;
    deductions: Deduction[];
}

/** The fields that the user edits on a recurring income. */
export interface RecurringFields extends MoneyValues {
    label: string;
    frequency: PayFrequency;
}

/**
 * A pending change of a recurring income, keyed by its plannedIncomeId, or by a `new:` key for a new
 * income. An "edit" draft exists while the edit is open, also before the values change.
 */
export type RecurringDraft =
    | (RecurringFields & {
          kind: "edit";
          /** YYYY-MM, or "" for no end. */
          endMonth: string;
          scope: ChangeScope;
          explanation: string;
      })
    | (RecurringFields & { kind: "new"; incomeSourceId: string; explanation: string })
    | { kind: "undo"; explanation: string };

export const NEW_KEY_PREFIX = "new:";

export function isNewKey(key: string): boolean {
    return key.startsWith(NEW_KEY_PREFIX);
}

/** The draft for an open edit, with the values of the month. A pinned value most likely changes again for this month only. */
export function startEdit(income: IncomeMonthRecurring): Extract<RecurringDraft, { kind: "edit" }> {
    return {
        kind: "edit",
        label: income.label,
        frequency: income.frequency,
        gross: income.gross,
        deductions: income.deductions.map((d) => ({ ...d })),
        endMonth: income.carriedRecurringIncome?.endMonth ?? "",
        scope: income.hasPinnedRecurringIncome ? "THIS_MONTH" : "FORWARD",
        explanation: "",
    };
}

/** The draft of a new recurring income of a source. */
export function startNew(incomeSourceId: string): Extract<RecurringDraft, { kind: "new" }> {
    return {
        kind: "new",
        incomeSourceId,
        label: "",
        frequency: "biweekly",
        gross: 0,
        deductions: [],
        explanation: "",
    };
}

function sameDeductions(a: readonly Deduction[], b: readonly Deduction[]): boolean {
    return (
        a.length === b.length &&
        a.every((d, i) => d.label.trim() === b[i].label && d.kind === b[i].kind && d.amount === b[i].amount)
    );
}

/** True if the draft changes the income. An open edit with the values of the month is no change. */
export function isChange(draft: RecurringDraft, income: IncomeMonthRecurring | undefined): boolean {
    if (draft.kind !== "edit") return true;
    if (income === undefined) return false;
    const endMonth = income.carriedRecurringIncome?.endMonth ?? "";
    return (
        draft.label.trim() !== income.label ||
        draft.frequency !== income.frequency ||
        draft.gross !== income.gross ||
        !sameDeductions(draft.deductions, income.deductions) ||
        (draft.scope === "FORWARD" && draft.endMonth !== endMonth) ||
        // A move from a pinned value back to "From this month on" clears the pin, so it is a change too.
        (draft.scope === "FORWARD" && income.hasPinnedRecurringIncome)
    );
}

/** The net amount of one payment. */
export function netOf(money: MoneyValues): number {
    return money.gross - money.deductions.reduce((sum, d) => sum + d.amount, 0);
}

/** The problems of the fields, in the words of the page. The server refuses the same values. */
export function fieldProblems(fields: RecurringFields | (MoneyValues & { label: string })): string[] {
    const problems: string[] = [];
    if (fields.label.trim() === "") problems.push("Enter a label.");
    if (fields.label.trim().length > LABEL_MAX) problems.push(`The label can have at most ${LABEL_MAX} characters.`);
    if (fields.deductions.some((d) => d.label.trim() === "")) problems.push("Give each deduction a name.");
    if (fields.deductions.some((d) => d.label.trim().length > LABEL_MAX)) {
        problems.push(`A deduction name can have at most ${LABEL_MAX} characters.`);
    }
    if (netOf(fields) < 0) problems.push("The deductions are more than the gross amount.");
    return problems;
}

export interface PendingChange {
    key: string;
    draft: RecurringDraft;
    income: IncomeMonthRecurring | undefined;
}

/** The pending changes, and the open edits that change nothing yet. */
export function splitDrafts(
    drafts: ReadonlyMap<string, RecurringDraft>,
    recurring: readonly IncomeMonthRecurring[],
): { changes: PendingChange[]; openEdits: number } {
    const byId = new Map(recurring.map((r) => [r.plannedIncomeId, r]));
    const changes: PendingChange[] = [];
    let openEdits = 0;
    for (const [key, draft] of drafts) {
        const income = byId.get(key);
        if (isChange(draft, income)) changes.push({ key, draft, income });
        else openEdits++;
    }
    return { changes, openEdits };
}

/** The number of changes with a missing explanation, and with a problem in the fields. */
export function countProblems(changes: readonly PendingChange[]): { missing: number; invalid: number } {
    return {
        missing: changes.filter((c) => c.draft.explanation.trim() === "").length,
        invalid: changes.filter((c) => c.draft.kind !== "undo" && fieldProblems(c.draft).length > 0).length,
    };
}

/** The income sources that cannot be deactivated now, because an income of the source has a pending change. */
export function sourcesWithChanges(changes: readonly PendingChange[]): Set<string> {
    return new Set(
        changes.flatMap(({ draft, income }) => {
            if (draft.kind === "new") return [draft.incomeSourceId];
            return income ? [income.incomeSourceId] : [];
        }),
    );
}

function cleanMoney(money: MoneyValues): MoneyValues {
    return {
        gross: money.gross,
        deductions: money.deductions.map((d) => ({ label: d.label.trim(), kind: d.kind, amount: d.amount })),
    };
}

/** The recurring income of an "edit" or a "new" draft, as the server takes it. */
export function toRecurringIncome(
    draft: Extract<RecurringDraft, { kind: "edit" | "new" }>,
    incomeSourceId: string,
): RecurringIncome {
    const value: RecurringIncome = {
        incomeSourceId,
        label: draft.label.trim(),
        frequency: draft.frequency,
        ...cleanMoney(draft),
    };
    if (draft.kind === "edit" && draft.endMonth !== "") value.endMonth = draft.endMonth;
    return value;
}

/** The changes of the user, each with its explanation. */
export function userChanges(changes: readonly PendingChange[]): RecurringIncomeChange[] {
    return changes.flatMap(({ key, draft, income }): RecurringIncomeChange[] => {
        const explanation = draft.explanation.trim();
        if (draft.kind === "new") {
            return [{ action: "SET", recurringIncome: toRecurringIncome(draft, draft.incomeSourceId), explanation }];
        }
        if (income === undefined) return [];
        if (draft.kind === "undo") {
            return [
                income.hasPinnedRecurringIncome
                    ? { action: "CLEAR_PIN", plannedIncomeId: key, explanation }
                    : { action: "CLEAR", plannedIncomeId: key, explanation },
            ];
        }
        const value = toRecurringIncome(draft, income.incomeSourceId);
        if (draft.scope === "FORWARD") {
            // "From this month on" sets the carried value, and clears a value for this month only.
            const set: RecurringIncomeChange = {
                action: "SET",
                plannedIncomeId: key,
                recurringIncome: value,
                explanation,
            };
            return income.hasPinnedRecurringIncome
                ? [set, { action: "CLEAR_PIN", plannedIncomeId: key, explanation }]
                : [set];
        }
        // "This month only" keeps the end month of the carried value.
        const pinned: RecurringIncome = { ...value };
        delete pinned.endMonth;
        const carriedEnd = income.carriedRecurringIncome?.endMonth;
        if (carriedEnd !== undefined) pinned.endMonth = carriedEnd;
        return [{ action: "SET_PIN", plannedIncomeId: key, recurringIncome: pinned, explanation }];
    });
}

export type IncomeSaveRequest = {
    kind: "update" | "replace";
    month: string;
    changes: RecurringIncomeChange[];
    override: boolean;
};

/**
 * The one request for the recurring changes, or null when nothing changes.
 * - A future month: `/update` with only the changes of the user.
 * - A dense month: `/replace` with the changes of the user, and the carried value of each other
 *   recurring income of the month again, with no explanation. The server skips each value that did not
 *   change.
 */
export function planSave(
    month: string,
    future: boolean,
    income: IncomeMonth,
    changes: readonly PendingChange[],
    override: boolean,
): IncomeSaveRequest | null {
    const own = userChanges(changes);
    if (own.length === 0) return null;
    if (future) return { kind: "update", month, changes: own, override };
    const changedIds = new Set(changes.map((c) => c.key));
    const others = income.recurring.flatMap((r): RecurringIncomeChange[] =>
        r.carriedRecurringIncome === null || changedIds.has(r.plannedIncomeId)
            ? []
            : [{ action: "SET", plannedIncomeId: r.plannedIncomeId, recurringIncome: r.carriedRecurringIncome }],
    );
    return { kind: "replace", month, changes: [...others, ...own], override };
}

/** The undo that an income with no edit offers, or null. */
export function undoKind(income: IncomeMonthRecurring, future: boolean): "pin" | "carried" | null {
    if (income.hasPinnedRecurringIncome) return "pin";
    if (future && income.inherited === false) return "carried";
    return null;
}

/** True if the income ended before the current month. Only the admin override can change it. */
export function endedBefore(income: IncomeMonthRecurring, currentMonth: string): boolean {
    const end = income.carriedRecurringIncome?.endMonth;
    return end !== undefined && end < currentMonth;
}

export interface MonthTotals {
    gross: number;
    deductions: number;
    net: number;
}

function monthlyOf(fields: MoneyValues, frequency: PayFrequency): MonthTotals {
    const times = PAYMENTS_PER_MONTH[frequency];
    const deductions = fields.deductions.reduce((sum, d) => sum + d.amount, 0);
    return { gross: fields.gross * times, deductions: deductions * times, net: (fields.gross - deductions) * times };
}

function add(a: MonthTotals, b: MonthTotals): MonthTotals {
    return { gross: a.gross + b.gross, deductions: a.deductions + b.deductions, net: a.net + b.net };
}

const _ZERO: MonthTotals = { gross: 0, deductions: 0, net: 0 };

/** The month amount of one recurring income, with its draft. An undo counts as the current value until the save. */
export function incomeMonthTotals(
    income: IncomeMonthRecurring | undefined,
    draft: RecurringDraft | undefined,
): MonthTotals {
    if (draft !== undefined && draft.kind !== "undo") return monthlyOf(draft, draft.frequency);
    return income ? monthlyOf(income, income.frequency) : _ZERO;
}

/** The KPIs of the month: each recurring income with its draft, each new income, and each one-time income. */
export function monthTotals(income: IncomeMonth, drafts: ReadonlyMap<string, RecurringDraft>): MonthTotals {
    let total = _ZERO;
    for (const r of income.recurring) total = add(total, incomeMonthTotals(r, drafts.get(r.plannedIncomeId)));
    for (const [key, draft] of drafts) {
        if (isNewKey(key)) total = add(total, incomeMonthTotals(undefined, draft));
    }
    for (const o of income.oneTime) total = add(total, monthlyOf(o, "monthly"));
    return total;
}

/**
 * The sources that get a card: each active source, and a deactivated source that has an income in the
 * month or a pending change. They are in the order of the sources.
 */
export function sourcesWithCards(
    sources: readonly IncomeSource[],
    income: IncomeMonth,
    pendingSourceIds: ReadonlySet<string>,
): IncomeSource[] {
    const withIncome = new Set(income.recurring.map((r) => r.incomeSourceId));
    return [...sources]
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .filter((s) => s.active || withIncome.has(s.incomeSourceId) || pendingSourceIds.has(s.incomeSourceId));
}

/**
 * The order of all the sources after a move of one card up or down. The move is among the cards that
 * show. The list still holds each source, because the server requires all of them.
 */
export function moveSource(
    sources: readonly IncomeSource[],
    visibleIds: readonly string[],
    incomeSourceId: string,
    step: -1 | 1,
): string[] {
    const all = [...sources].sort((a, b) => a.sortOrder - b.sortOrder).map((s) => s.incomeSourceId);
    const neighbour = visibleIds[visibleIds.indexOf(incomeSourceId) + step];
    if (neighbour === undefined) return all;
    const from = all.indexOf(incomeSourceId);
    const to = all.indexOf(neighbour);
    [all[from], all[to]] = [all[to], all[from]];
    return all;
}

/** An empty deduction for the "Add deduction" button. */
export function newDeduction(): Deduction {
    return { label: "", kind: "TAX" satisfies DeductionKind, amount: 0 };
}
