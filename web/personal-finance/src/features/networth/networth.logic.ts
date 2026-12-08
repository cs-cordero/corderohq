import { addMonths, formatMonthShort } from "../../format";
import type { Account, NetWorthHistory, NetWorthMonth } from "../../types";

/** The range control of the chart and the table. */
export type Range = "12M" | "3Y" | "All";

/** The month as a column head, such as "Oct ’26". */
export function columnLabel(yearMonth: string): string {
    const [name, year] = formatMonthShort(yearMonth).split(" ");
    return `${name} ’${year.slice(2)}`;
}

/** True when an account counts in the totals: it is not excluded from net worth. */
function counts(account: Account | undefined): boolean {
    return account !== undefined && !account.excludedFromNetWorth;
}

/**
 * "Invested" of a month: the total assets minus the values of the real estate accounts that count in
 * net worth. A vehicle is not real estate, so it counts as invested.
 */
export function invested(history: NetWorthHistory, yearMonth: string): number {
    const byId = new Map(history.accounts.map((a) => [a.accountId, a]));
    const values = history.values[yearMonth] ?? {};
    let realEstate = 0;
    for (const [accountId, value] of Object.entries(values)) {
        const account = byId.get(accountId);
        if (counts(account) && account?.accountType === "real_estate" && !account.liability) realEstate += value;
    }
    return (history.totals[yearMonth]?.assets ?? 0) - realEstate;
}

/** The newest month of the history, or null when the history has no month. */
export function latestMonth(history: NetWorthHistory): string | null {
    return history.months.length > 0 ? history.months[history.months.length - 1] : null;
}

/**
 * "Change this year": the net worth of the newest month minus the net worth of December of the year
 * before. With no such December, the first month of the year of the newest month is the base.
 */
export function changeThisYear(history: NetWorthHistory): { value: number; since: string } | null {
    const latest = latestMonth(history);
    if (latest === null) return null;
    const year = Number(latest.slice(0, 4));
    const december = `${year - 1}-12`;
    const since = history.totals[december]
        ? december
        : history.months.find((m) => m.startsWith(`${year}-`) && history.totals[m] !== undefined);
    if (since === undefined) return null;
    return { value: history.totals[latest].netWorth - history.totals[since].netWorth, since };
}

/** The months of the history in a range, oldest first. The range counts back from the newest month. */
export function monthsInRange(months: readonly string[], range: Range): string[] {
    if (range === "All" || months.length === 0) return [...months];
    const latest = months[months.length - 1];
    const first = addMonths(latest, range === "12M" ? -11 : -35);
    return months.filter((m) => m >= first);
}

/**
 * A short amount for an axis or a dot, such as "$540K" or "$1.25M". The value is in millionths of a
 * dollar. The minus sign is U+2212.
 */
export function abbrev(millionths: number): string {
    const dollars = Math.abs(millionths) / 1_000_000;
    const sign = millionths < 0 ? "−" : "";
    if (dollars >= 1_000_000) return `${sign}$${(dollars / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`;
    if (dollars >= 1_000) return `${sign}$${Math.round(dollars / 1_000)}K`;
    return `${sign}$${Math.round(dollars)}`;
}

export interface Axis {
    lo: number;
    hi: number;
    /** The values of the grid lines, from `lo` to `hi`. */
    ticks: number[];
}

/**
 * The vertical axis of the chart. A step is 1, 2, 2.5, 5, or 10 times a power of ten, the first one that
 * is at least a quarter of the span. The axis does not have to include zero.
 */
export function axisFor(values: readonly number[]): Axis {
    const low = Math.min(...values);
    const high = Math.max(...values);
    // A flat line gets a span from its own size, so that it shows in the middle of the chart.
    const raw = high > low ? (high - low) / 4 : Math.max(Math.abs(high) / 4, 1_000_000);
    const power = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map((k) => k * power).find((s) => s >= raw) ?? 10 * power;
    let lo = Math.floor(low / step) * step;
    let hi = Math.ceil(high / step) * step;
    if (lo === hi) {
        lo -= step;
        hi += step;
    }
    const ticks: number[] = [];
    for (let i = 0; lo + i * step <= hi + step / 1000; i++) ticks.push(lo + i * step);
    return { lo, hi, ticks };
}

/** The labels under the chart: each two months back from the newest for 12M, else the year at each January. */
export function xLabels(months: readonly string[], range: Range): { index: number; label: string }[] {
    const last = months.length - 1;
    return months.flatMap((m, index) => {
        if (range === "12M")
            return (last - index) % 2 === 0 ? [{ index, label: formatMonthShort(m).split(" ")[0] }] : [];
        return m.endsWith("-01") ? [{ index, label: m.slice(0, 4) }] : [];
    });
}

/** One asset class of the newest month, with its share of the total. */
export interface ClassShare {
    assetClass: string;
    value: number;
    /** From 0 to 1. */
    share: number;
}

/**
 * The assets of a month by class, largest first. Only asset accounts that count in net worth add in. A
 * class with no stored value uses its carried value. A class with no value at all, or a value of zero,
 * is not in the list.
 */
export function assetsByClass(
    view: NetWorthMonth,
    accounts: readonly Account[],
): { classes: ClassShare[]; total: number; invested: number } {
    const byId = new Map(accounts.map((a) => [a.accountId, a]));
    const sums = new Map<string, number>();
    let realEstate = 0;
    for (const row of view.rows) {
        const account = byId.get(row.accountId);
        if (!counts(account) || account?.liability) continue;
        for (const entry of row.classes) {
            const value = entry.value ?? entry.prefill?.value ?? 0;
            sums.set(entry.assetClass, (sums.get(entry.assetClass) ?? 0) + value);
            if (account?.accountType === "real_estate") realEstate += value;
        }
    }
    const total = [...sums.values()].reduce((a, b) => a + b, 0);
    const classes = [...sums]
        .filter(([, value]) => value > 0)
        .map(([assetClass, value]) => ({ assetClass, value, share: total > 0 ? value / total : 0 }))
        .sort((a, b) => b.value - a.value);
    return { classes, total, invested: total - realEstate };
}

/** The colour token of an asset class. A class with no colour of its own uses the Real Estate grey. */
export function classColor(assetClass: string): string {
    const tokens: Record<string, string> = {
        target_date: "--class-target-date",
        us_equity_large_cap: "--class-us-large-cap",
        cash: "--class-cash",
        bonds: "--class-bonds",
        intl_equity: "--class-international",
    };
    return `var(${tokens[assetClass] ?? "--class-real-estate"})`;
}

/** The pie slices of the classes, in their order. Each slice starts where the slice before it ends. */
export function pieSlices(classes: readonly ClassShare[]): (ClassShare & { start: number; end: number })[] {
    const ends = classes.map((_, i) => classes.slice(0, i + 1).reduce((sum, c) => sum + c.share, 0));
    return classes.map((c, i) => ({ ...c, start: i === 0 ? 0 : ends[i - 1], end: ends[i] }));
}

/** The SVG path of one pie slice in a unit circle, from `start` to `end` as shares from 0 to 1. Zero is at the top. */
export function slicePath(start: number, end: number): string {
    const point = (share: number) => {
        const angle = share * 2 * Math.PI - Math.PI / 2;
        return `${Math.cos(angle).toFixed(4)} ${Math.sin(angle).toFixed(4)}`;
    };
    const large = end - start > 0.5 ? 1 : 0;
    return `M0 0 L${point(start)} A1 1 0 ${large} 1 ${point(end)} Z`;
}

/** The percent text of a share, such as "34.5%". */
export function percentText(share: number): string {
    return `${(share * 100).toFixed(1)}%`;
}

/** One account row of the balances table. */
export interface BalanceRow {
    account: Account;
    /** "{type} · {owners}", then the state of the account. */
    meta: string;
    /** True when the account does not count in net worth. The row is then muted. */
    excluded: boolean;
}

/**
 * The rows of one section of the balances table: the active accounts in their order, then the inactive
 * accounts. The meta line names the type, the owners, and the state.
 */
export function balanceRows(
    accounts: readonly Account[],
    liability: boolean,
    typeLabel: (accountType: string) => string,
    owners: (account: Account) => string,
): BalanceRow[] {
    const section = accounts.filter((a) => a.liability === liability);
    const ordered = [...section.filter((a) => a.active), ...section.filter((a) => !a.active)];
    return ordered.map((account) => {
        const parts = [typeLabel(account.accountType), owners(account)];
        if (!account.active) {
            const closed = account.liability ? "paid off" : "closed";
            parts.push(
                account.deactivatedYearMonth
                    ? `${closed} ${formatMonthShort(account.deactivatedYearMonth)}`
                    : "inactive",
            );
        }
        if (account.excludedFromNetWorth) parts.push("not counted");
        return { account, meta: parts.join(" · "), excluded: account.excludedFromNetWorth };
    });
}
