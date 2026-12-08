import { formatMoney, formatMonthShort, parseCurrencyInput } from "../../format";
import {
    ACCOUNT_TYPE_META,
    ASSET_CLASS_LABELS,
    CASH_FLOW_ROLES,
    type Account,
    type AccountCreate,
    type AccountUpdate,
    type CashFlowRole,
    type LoanTerms,
} from "../../types";

// The account type sets everything else: the liability flag, whether the asset class is fixed, and
// whether the loan fields show. So the form holds the type, and it reads the rest from
// ACCOUNT_TYPE_META. It keeps no separate copy of those values.
export interface AccountForm {
    name: string;
    accountType: string;
    /** The classes that the account holds. A type with a fixed class has only that class. */
    assetClasses: string[];
    /** Necessary when the classes hold "target_date", else null. */
    targetYear: number | null;
    /** The personIds of the owners. At least one. */
    owners: string[];
    excludedFromNetWorth: boolean;
    notes: string;
    /** The interest rate in percent, such as "4.875". */
    loanRatePct: string;
    /** The monthly payment in dollars, such as "2500.00". */
    loanPayment: string;
    /** YYYY-MM, or "" for none. */
    loanPayoff: string;
    /** "" means the default role of the type. */
    cashFlowRole: string;
    /** The last four digits, with commas between them, such as "1234, 5678". */
    accountNumberLastFour: string;
}

/** One account in the draft. A new account has no `accountId` until the save creates it. */
export interface AccountDraft {
    /** A stable key for React: the accountId, or a temporary key for a new account. */
    key: string;
    accountId?: string;
    active: boolean;
    form: AccountForm;
}

/** The type of a new account. */
export const NEW_ACCOUNT_TYPE = "brokerage";

export function emptyForm(accountType = NEW_ACCOUNT_TYPE): AccountForm {
    const fixed = ACCOUNT_TYPE_META[accountType]?.fixedAssetClass ?? null;
    return {
        name: "",
        accountType,
        assetClasses: fixed ? [fixed] : [],
        targetYear: null,
        owners: [],
        excludedFromNetWorth: false,
        notes: "",
        loanRatePct: "",
        loanPayment: "",
        loanPayoff: "",
        cashFlowRole: "",
        accountNumberLastFour: "",
    };
}

/** Read the "last four" field. Each entry must be 4 digits. Throw an Error for a bad entry. */
export function parseAccountNumberLastFour(text: string): string[] {
    const entries = text
        .split(",")
        .map((t) => t.trim())
        .filter((t) => t !== "");
    for (const entry of entries) {
        if (!/^\d{4}$/.test(entry)) throw new Error("Last four must be 4 digits");
    }
    return entries;
}

export function formFromAccount(account: Account): AccountForm {
    const lt = account.loanTerms;
    return {
        name: account.name,
        accountType: account.accountType,
        assetClasses: [...account.assetClasses],
        targetYear: account.targetYear ?? null,
        owners: [...account.owners],
        excludedFromNetWorth: account.excludedFromNetWorth,
        notes: account.notes ?? "",
        // Remove the float noise of rate * 100 (0.04875 gives "4.875").
        loanRatePct: lt ? String(+(lt.interestRate * 100).toFixed(6)) : "",
        loanPayment: lt ? (lt.monthlyPayment / 1_000_000).toFixed(2) : "",
        loanPayoff: lt ? lt.payoffYearMonth : "",
        cashFlowRole: account.cashFlowRole ?? "",
        accountNumberLastFour: (account.accountNumberLastFour ?? []).join(", "),
    };
}

/**
 * The loan terms of the form. Return them when all three fields have a value, and null when none has
 * one or the type has no loan terms. Throw an Error when only some have a value, because the server
 * takes all of them or none.
 */
export function buildLoanTerms(form: AccountForm): LoanTerms | null {
    if (!ACCOUNT_TYPE_META[form.accountType]?.amortizing) return null;
    const rate = form.loanRatePct.trim();
    const payment = form.loanPayment.trim();
    const payoff = form.loanPayoff.trim();
    const filled = [rate, payment, payoff].filter((v) => v !== "");
    if (filled.length === 0) return null;
    if (filled.length < 3) throw new Error("Fill in the rate, the payment, and the payoff month, or none of them");
    const ratePct = Number(rate);
    if (rate === "" || isNaN(ratePct) || ratePct < 0 || ratePct >= 100) {
        throw new Error("The interest rate must be a percent from 0 to less than 100");
    }
    const paymentMillionths = parseCurrencyInput(payment);
    if (paymentMillionths === null || paymentMillionths < 0) {
        throw new Error("The monthly payment must be a dollar amount of 0 or more");
    }
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(payoff)) throw new Error("Pick a payoff month");
    return {
        // Percent to a decimal. The rounding removes binary float noise (4.875 gives 0.04875).
        interestRate: +(ratePct / 100).toFixed(8),
        monthlyPayment: paymentMillionths,
        payoffYearMonth: payoff,
    };
}

/**
 * A change of the type. It sets the fixed class of the new type, clears a target year that no longer
 * applies, and clears the loan fields of a type that has no loan terms.
 */
export function changeAccountType(form: AccountForm, accountType: string): AccountForm {
    const meta = ACCOUNT_TYPE_META[accountType];
    const fixedBefore = ACCOUNT_TYPE_META[form.accountType]?.fixedAssetClass ?? null;
    let assetClasses: string[];
    if (meta?.fixedAssetClass) assetClasses = [meta.fixedAssetClass];
    // The fixed class of the old type is not a choice of the new type.
    else assetClasses = fixedBefore ? [] : form.assetClasses;
    return {
        ...form,
        accountType,
        assetClasses,
        targetYear: assetClasses.includes("target_date") ? form.targetYear : null,
        loanRatePct: meta?.amortizing ? form.loanRatePct : "",
        loanPayment: meta?.amortizing ? form.loanPayment : "",
        loanPayoff: meta?.amortizing ? form.loanPayoff : "",
    };
}

/** Add or take out one asset class. The target year clears when "target_date" goes. */
export function toggleAssetClass(form: AccountForm, assetClass: string, checked: boolean): AccountForm {
    const assetClasses = checked
        ? [...form.assetClasses.filter((c) => c !== assetClass), assetClass]
        : form.assetClasses.filter((c) => c !== assetClass);
    return {
        ...form,
        assetClasses,
        targetYear: assetClasses.includes("target_date") ? form.targetYear : null,
    };
}

/** True when the user picks the asset classes: the type is not a liability and has no fixed class. */
export function chosenClasses(accountType: string): boolean {
    const meta = ACCOUNT_TYPE_META[accountType];
    return meta !== undefined && !meta.liability && meta.fixedAssetClass === null;
}

export function isLiability(accountType: string): boolean {
    return ACCOUNT_TYPE_META[accountType]?.liability ?? false;
}

/** The first problem of an account, or null. "Done" and "Save" wait while an account has one. */
export function accountProblem(draft: AccountDraft, all: readonly AccountDraft[]): string | null {
    const form = draft.form;
    const name = form.name.trim();
    if (name === "") return "Name is required";
    if (name.length > 100) return "Use at most 100 characters for the name";
    const lower = name.toLowerCase();
    if (all.some((d) => d.key !== draft.key && d.form.name.trim().toLowerCase() === lower)) {
        return "An account with that name exists";
    }
    if (form.owners.length === 0) return "Pick at least one owner";
    if (chosenClasses(form.accountType) && form.assetClasses.length === 0) return "Pick at least one asset class";
    if (form.assetClasses.includes("target_date") && form.targetYear === null) return "Pick a target year";
    if (form.notes.trim().length > 1000) return "Use at most 1,000 characters for the notes";
    try {
        parseAccountNumberLastFour(form.accountNumberLastFour);
        buildLoanTerms(form);
    } catch (err) {
        return err instanceof Error ? err.message : String(err);
    }
    return null;
}

/** The draft of the accounts that the server holds, in the order of the server. */
export function draftOf(accounts: readonly Account[]): AccountDraft[] {
    return [...accounts]
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
        .map((a) => ({ key: a.accountId, accountId: a.accountId, active: a.active, form: formFromAccount(a) }));
}

/** The ids of the order request: the assets in the order of the list, then the liabilities. */
export function orderIds(drafts: readonly AccountDraft[]): string[] {
    const ids = (liability: boolean) =>
        drafts.flatMap((d) => (d.accountId && isLiability(d.form.accountType) === liability ? [d.accountId] : []));
    return [...ids(false), ...ids(true)];
}

/** The loan terms, or null when they have a problem. The problem shows through `accountProblem`. */
function loanTermsOrNull(form: AccountForm): LoanTerms | null {
    try {
        return buildLoanTerms(form);
    } catch {
        return null;
    }
}

/** A text that is equal for two forms with the same loan terms, also when the terms have a problem. */
function loanKey(form: AccountForm): string {
    try {
        return JSON.stringify(buildLoanTerms(form));
    } catch {
        return `problem:${form.loanRatePct.trim()}|${form.loanPayment.trim()}|${form.loanPayoff}`;
    }
}

/** The entries of the "last four" field, with no check. `accountProblem` reports a bad entry. */
function lastFourEntries(text: string): string[] {
    return text
        .split(",")
        .map((t) => t.trim())
        .filter((t) => t !== "");
}

function cashFlowRoleValue(form: AccountForm): CashFlowRole | null {
    return CASH_FLOW_ROLES.find((r) => r === form.cashFlowRole) ?? null;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
    return a.length === b.length && a.every((value, i) => value === b[i]);
}

/** The body of a create. The create route takes no cash flow role and no last four. */
export function createBody(form: AccountForm): AccountCreate {
    const loanTerms = loanTermsOrNull(form);
    const notes = form.notes.trim();
    return {
        name: form.name.trim(),
        accountType: form.accountType,
        assetClasses: form.assetClasses,
        owners: form.owners,
        excludedFromNetWorth: form.excludedFromNetWorth,
        ...(form.assetClasses.includes("target_date") && form.targetYear !== null
            ? { targetYear: form.targetYear }
            : {}),
        ...(loanTerms ? { loanTerms } : {}),
        ...(notes ? { notes } : {}),
    };
}

/** The fields of a draft that differ from the stored account. An empty object means no change. */
export function updateBody(form: AccountForm, stored: AccountForm): AccountUpdate {
    const body: AccountUpdate = {};
    if (form.name.trim() !== stored.name) body.name = form.name.trim();
    if (!sameList(form.owners, stored.owners)) body.owners = form.owners;
    if (form.excludedFromNetWorth !== stored.excludedFromNetWorth)
        body.excludedFromNetWorth = form.excludedFromNetWorth;
    if (form.notes.trim() !== stored.notes.trim()) body.notes = form.notes.trim() || null;
    if (chosenClasses(form.accountType) && !sameList(form.assetClasses, stored.assetClasses)) {
        body.assetClasses = form.assetClasses;
    }
    if (form.targetYear !== stored.targetYear) body.targetYear = form.targetYear;
    if (loanKey(form) !== loanKey(stored)) body.loanTerms = loanTermsOrNull(form);
    if (form.cashFlowRole !== stored.cashFlowRole) body.cashFlowRole = cashFlowRoleValue(form);
    const lastFour = lastFourEntries(form.accountNumberLastFour);
    if (!sameList(lastFour, lastFourEntries(stored.accountNumberLastFour))) body.accountNumberLastFour = lastFour;
    return body;
}

/** One request of the save, in the order that the save sends them. */
export type SaveStep =
    | { kind: "create"; key: string; body: AccountCreate; budgetFields: AccountUpdate | null }
    | { kind: "update"; accountId: string; body: AccountUpdate }
    | { kind: "deactivate" | "reactivate"; accountId: string }
    | { kind: "reorder" };

/**
 * The requests that make the server match the draft: the creates, the updates, the deactivations and
 * the reactivations, then one reorder. A create sends the cash flow role and the last four in a second
 * request, because the create route does not take them. The page puts the new id in the draft after the
 * create, so a later Save sends that second request as an update when it failed.
 */
export function saveSteps(server: readonly Account[], drafts: readonly AccountDraft[]): SaveStep[] {
    const byId = new Map(server.map((a) => [a.accountId, a]));
    const creates: SaveStep[] = [];
    const updates: SaveStep[] = [];
    const states: SaveStep[] = [];
    for (const d of drafts) {
        const stored = d.accountId ? byId.get(d.accountId) : undefined;
        if (!d.accountId) {
            const role = cashFlowRoleValue(d.form);
            const lastFour = lastFourEntries(d.form.accountNumberLastFour);
            const budgetFields =
                role !== null || lastFour.length > 0 ? { cashFlowRole: role, accountNumberLastFour: lastFour } : null;
            creates.push({ kind: "create", key: d.key, body: createBody(d.form), budgetFields });
        } else if (stored) {
            const body = updateBody(d.form, formFromAccount(stored));
            if (Object.keys(body).length > 0) updates.push({ kind: "update", accountId: d.accountId, body });
            if (d.active !== stored.active) {
                states.push({ kind: d.active ? "reactivate" : "deactivate", accountId: d.accountId });
            }
        }
    }
    const orderChanged = !sameList(orderIds(drafts), orderIds(draftOf(server)));
    const reorder: SaveStep[] = creates.length > 0 || orderChanged ? [{ kind: "reorder" }] : [];
    return [...creates, ...updates, ...states, ...reorder];
}

/** True when the draft of a saved account differs from the server. */
export function accountChanged(draft: AccountDraft, server: readonly Account[]): boolean {
    if (!draft.accountId) return true;
    const stored = server.find((a) => a.accountId === draft.accountId);
    if (!stored) return false;
    return draft.active !== stored.active || Object.keys(updateBody(draft.form, formFromAccount(stored))).length > 0;
}

/** The count of the save bar: each account with a change, and 1 more when the order of the saved accounts changed. */
export function changeCount(server: readonly Account[], drafts: readonly AccountDraft[]): number {
    const changed = drafts.filter((d) => accountChanged(d, server)).length;
    const saved = drafts.filter((d) => d.accountId !== undefined && server.some((a) => a.accountId === d.accountId));
    const orderChanged = !sameList(orderIds(saved), orderIds(draftOf(server)));
    return changed + (orderChanged ? 1 : 0);
}

/**
 * Move one account up or down in its table, past the next row that the table shows. `visible` holds the
 * keys of the rows that show. The other rows keep their places.
 */
export function moveAccount(
    drafts: readonly AccountDraft[],
    key: string,
    direction: -1 | 1,
    visible: ReadonlySet<string>,
): AccountDraft[] {
    const moving = drafts.find((d) => d.key === key);
    if (!moving) return [...drafts];
    const liability = isLiability(moving.form.accountType);
    const table = drafts.filter((d) => isLiability(d.form.accountType) === liability && visible.has(d.key));
    const target = table[table.indexOf(moving) + direction];
    if (!target) return [...drafts];
    const rest = drafts.filter((d) => d.key !== key);
    const at = rest.indexOf(target);
    rest.splice(direction === -1 ? at : at + 1, 0, moving);
    return rest;
}

/** The asset classes as the table shows them, such as "Bonds, Target Date (2055)". */
export function classText(form: AccountForm): string {
    if (form.assetClasses.length === 0) return "—";
    return form.assetClasses
        .map((c) => {
            const label = ASSET_CLASS_LABELS[c] ?? c;
            return c === "target_date" && form.targetYear !== null ? `${label} (${form.targetYear})` : label;
        })
        .join(", ");
}

/** The loan line under the name, such as "3.125% · $1,820.00/mo · payoff Oct 2044", or null. */
export function loanText(form: AccountForm): string | null {
    const terms = loanTermsOrNull(form);
    if (!terms) return null;
    const rate = `${+(terms.interestRate * 100).toFixed(6)}%`;
    return `${rate} · ${formatMoney(terms.monthlyPayment)}/mo · payoff ${formatMonthShort(terms.payoffYearMonth)}`;
}

/** The last four as the table shows them, such as "(*1234, *9031)", or null. */
export function lastFourText(form: AccountForm): string | null {
    const entries = lastFourEntries(form.accountNumberLastFour).filter((t) => /^\d{4}$/.test(t));
    return entries.length > 0 ? `(${entries.map((e) => `*${e}`).join(", ")})` : null;
}

/** The text of a save, such as "Saved 2 changes." */
export function savedText(count: number): string {
    return count === 1 ? "Saved 1 change." : `Saved ${count} changes.`;
}
