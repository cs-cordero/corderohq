import type { Account, NetWorthClassEntry, NetWorthHistory, NetWorthMonth, NetWorthRow } from "../../types";

/**
 * The changes of the page. `values` holds the amount of each changed money input, in millionths, or null for
 * an input that the user emptied. Its key is `valueKey`. `notes` holds the typed note of each changed note
 * input, by accountId.
 */
export interface Drafts {
    values: ReadonlyMap<string, number | null>;
    notes: ReadonlyMap<string, string>;
}

export const NO_DRAFTS: Drafts = { values: new Map(), notes: new Map() };

export function valueKey(accountId: string, assetClass: string): string {
    return `${accountId}|${assetClass}`;
}

/** An amount in millionths as the gray text of an empty money input, such as "1,234.56". */
export function placeholderText(millionths: number): string {
    return (millionths / 1_000_000).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** What one money input shows, and what counts for it. */
export interface CellState {
    /** The amount in the input, or null for an empty input. */
    value: number | null;
    /** The gray text of an empty input: the carried value, or "0.00". */
    placeholder: string;
    /** The month of the carried value, when the input is empty and a carried value applies. */
    carriedFrom: string | null;
    /** The value that the totals use, in millionths. */
    effective: number;
    /** The value that Save sends, or null when the request leaves the class out. */
    send: number | null;
    /** True when the user typed an amount. */
    typed: boolean;
    /** True when the input differs from the stored value: a new amount, or an emptied stored value. */
    changed: boolean;
}

/**
 * The state of one input. A stored value shows in the input. An empty input shows the carried value in
 * gray, and Save sends that carried value. This also applies to an input that the user empties.
 */
export function cellState(entry: NetWorthClassEntry, draft: number | null | undefined): CellState {
    const stored = entry.value;
    const carried = entry.prefill?.value ?? null;
    const value = draft === undefined ? stored : draft;
    const placeholder = carried !== null ? placeholderText(carried) : "0.00";
    if (value === null) {
        return {
            value,
            placeholder,
            carriedFrom: carried !== null ? (entry.prefill?.fromYearMonth ?? null) : null,
            effective: carried ?? 0,
            send: carried,
            typed: false,
            changed: stored !== null,
        };
    }
    return {
        value,
        placeholder,
        carriedFrom: null,
        effective: value,
        send: value,
        typed: draft !== undefined,
        changed: value !== stored,
    };
}

/** The note that an account shows: the typed note, or else the stored note. */
export function noteText(row: NetWorthRow, drafts: Drafts): string {
    return drafts.notes.get(row.accountId) ?? row.note ?? "";
}

function noteChanged(row: NetWorthRow, drafts: Drafts): boolean {
    return noteText(row, drafts).trim() !== (row.note ?? "").trim();
}

function cellOf(row: NetWorthRow, entry: NetWorthClassEntry, drafts: Drafts): CellState {
    return cellState(entry, drafts.values.get(valueKey(row.accountId, entry.assetClass)));
}

/** True when the month has at least one stored value. */
export function isRecorded(view: NetWorthMonth): boolean {
    return view.rows.some((row) => row.classes.some((c) => c.value !== null));
}

export interface MonthState {
    /** The inputs with a typed amount. */
    entered: number;
    /** The inputs whose value comes from an earlier month. */
    carried: number;
    /** The changes against the stored month: each changed input, and each changed note. */
    changes: number;
    assets: number;
    liabilities: number;
}

/** The counts and the totals of the month. An account that is excluded from net worth adds to no total. */
export function monthState(view: NetWorthMonth, accounts: readonly Account[], drafts: Drafts): MonthState {
    const byId = new Map(accounts.map((a) => [a.accountId, a]));
    const state: MonthState = { entered: 0, carried: 0, changes: 0, assets: 0, liabilities: 0 };
    for (const row of view.rows) {
        const account = byId.get(row.accountId);
        for (const entry of row.classes) {
            const cell = cellOf(row, entry, drafts);
            if (cell.typed) state.entered++;
            if (cell.changed) state.changes++;
            if (cell.carriedFrom !== null) state.carried++;
            if (account?.excludedFromNetWorth) continue;
            if (account?.liability) state.liabilities += cell.effective;
            else state.assets += cell.effective;
        }
        if (noteChanged(row, drafts)) state.changes++;
    }
    return state;
}

export interface SaveRow {
    accountId: string;
    note?: string | null;
    classes: { assetClass: string; value: number }[];
}

/**
 * The rows of the one save request. Each class of each account sends the typed value, or else the stored
 * value, or else the carried value. A class with none of them is not in the request. The note goes in
 * when it changed. An account with no class and no changed note is not in the request.
 */
export function saveRows(view: NetWorthMonth, drafts: Drafts): SaveRow[] {
    return view.rows.flatMap((row) => {
        const classes = row.classes.flatMap((entry) => {
            const cell = cellOf(row, entry, drafts);
            return cell.send === null ? [] : [{ assetClass: entry.assetClass, value: cell.send }];
        });
        const note = noteChanged(row, drafts) ? { note: noteText(row, drafts).trim() || null } : {};
        if (classes.length === 0 && !("note" in note)) return [];
        return [{ accountId: row.accountId, ...note, classes }];
    });
}

/** The newest month of the history before `month`, or null. "Change vs." and the previous column use it. */
export function previousMonth(history: NetWorthHistory, month: string): string | null {
    const earlier = history.months.filter((m) => m < month);
    return earlier.length > 0 ? earlier[earlier.length - 1] : null;
}
