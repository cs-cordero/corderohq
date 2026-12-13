import { useState } from "react";
import { fetchNetWorthHistory, fetchNetWorthMonth, fetchProfile } from "../../api";
import Money from "../../components/Money";
import PageHeader from "@corderohq/shared/components/PageHeader";
import { currentYearMonth, formatMonthName, formatMonthShort } from "../../format";
import { useAsyncData } from "@corderohq/shared/hooks/useAsyncData";
import table from "@corderohq/shared/styles/table.module.css";
import typeStyles from "@corderohq/shared/styles/type.module.css";
import { ACCOUNT_TYPE_LABELS, type NetWorthHistory } from "../../types";
import { LinkButton } from "@corderohq/shared/ui/Button";
import { cx } from "@corderohq/shared/ui/cx";
import EmptyState from "@corderohq/shared/ui/EmptyState";
import ErrorNotice from "@corderohq/shared/ui/ErrorNotice";
import Kpi, { KpiRow } from "@corderohq/shared/ui/Kpi";
import SegmentedControl from "@corderohq/shared/ui/SegmentedControl";
import Toggletip, { InfoMark } from "@corderohq/shared/ui/Toggletip";
import { ownersText } from "../shared/ownersText";
import ClassBreakdown from "./ClassBreakdown";
import NetWorthChart from "./NetWorthChart";
import {
    assetsByClass,
    type BalanceRow,
    balanceRows,
    changeThisYear,
    columnLabel,
    invested,
    latestMonth,
    monthsInRange,
    type Range,
} from "./networth.logic";
import styles from "./NetWorth.module.css";

const _RANGES: { value: Range; label: string }[] = [
    { value: "12M", label: "12M" },
    { value: "3Y", label: "3Y" },
    { value: "All", label: "All" },
];

const _INVESTED_TIP = "Includes only non-real estate assets";

async function loadNetWorth() {
    const [history, people] = await Promise.all([fetchNetWorthHistory(), fetchProfile()]);
    // The class values come from the month view of the newest month, which holds a value for each class.
    const latest = latestMonth(history);
    const view = latest === null ? null : await fetchNetWorthMonth(latest);
    return { history, people, view };
}

/** The net worth record: the KPIs, the chart, the assets by class, and the balances of each month. */
export default function NetWorthPage() {
    const { data, error, reload } = useAsyncData("net-worth", loadNetWorth);
    const [range, setRange] = useState<Range>("12M");
    const recordMonth = formatMonthName(currentYearMonth());
    const latest = data ? latestMonth(data.history) : null;

    const recordLink = (
        <LinkButton to="/net-worth/record" variant="primary" size="page">
            Record {recordMonth}
            <span aria-hidden="true">→</span>
        </LinkButton>
    );

    return (
        <div className={styles.page}>
            <PageHeader
                title="Net Worth"
                note={latest ? `Last recorded: ${formatMonthShort(latest)}` : undefined}
                actions={
                    data !== null && (
                        <>
                            {latest && (
                                <SegmentedControl
                                    label="Range"
                                    look="joined"
                                    size="page"
                                    options={_RANGES}
                                    value={range}
                                    onChange={setRange}
                                />
                            )}
                            {data.history.accounts.length > 0 && recordLink}
                        </>
                    )
                }
            />

            {error !== null && <ErrorNotice error={error} onRetry={() => void reload()} />}
            {data === null && error === null && <p className={styles.loading}>Loading…</p>}

            {data !== null && data.history.accounts.length === 0 && (
                <EmptyState
                    title="No accounts yet"
                    text="Add the accounts and debts you want to track, then record a month."
                    actions={
                        <LinkButton to="/accounts" variant="primary" size="page">
                            Add account
                        </LinkButton>
                    }
                />
            )}
            {data !== null && data.history.accounts.length > 0 && latest === null && (
                <EmptyState
                    title="No months recorded yet"
                    text="Record this month’s balances to start the chart. Later months carry them forward."
                    actions={recordLink}
                />
            )}
            {data !== null && latest !== null && (
                <Overview
                    history={data.history}
                    latest={latest}
                    range={range}
                    breakdown={data.view ? assetsByClass(data.view, data.history.accounts) : null}
                    owners={(ids) => ownersText(ids, data.people)}
                />
            )}
        </div>
    );
}

interface OverviewProps {
    history: NetWorthHistory;
    latest: string;
    range: Range;
    breakdown: ReturnType<typeof assetsByClass> | null;
    owners: (ownerIds: readonly string[]) => string;
}

/** The content of the page when the history has at least one month. */
function Overview({ history, latest, range, breakdown, owners }: OverviewProps) {
    const totals = history.totals[latest];
    const change = changeThisYear(history);
    const months = monthsInRange(history.months, range);
    const columns = [...months].reverse();
    const typeLabel = (t: string) => ACCOUNT_TYPE_LABELS[t] ?? t;
    const rowsOf = (liability: boolean) =>
        balanceRows(history.accounts, liability, typeLabel, (account) => owners(account.owners));
    const sections: { title: string; rows: BalanceRow[] }[] = [
        { title: "Assets", rows: rowsOf(false) },
        { title: "Liabilities", rows: rowsOf(true) },
    ];
    const latestCell = (m: string) => (m === latest ? styles.latestColumn : undefined);
    const totalRows: { name: string; value: (m: string) => number; tip?: string; className?: string }[] = [
        { name: "Total assets", value: (m) => history.totals[m]?.assets ?? 0, className: styles.totalFirst },
        { name: "Invested", value: (m) => invested(history, m), tip: _INVESTED_TIP },
        { name: "Total liabilities", value: (m) => history.totals[m]?.liabilities ?? 0 },
        { name: "Net worth", value: (m) => history.totals[m]?.netWorth ?? 0, className: styles.netWorthRow },
    ];

    return (
        <>
            <KpiRow label="Top line">
                <Kpi label={`Net worth · ${formatMonthShort(latest)}`} value={<Money value={totals.netWorth} />} />
                <Kpi label="Change this year" value={change ? <Money value={change.value} sign="always" /> : "—"} />
                <Kpi label="Total assets" value={<Money value={totals.assets} />} />
                <Kpi label="Invested" tip={_INVESTED_TIP} value={<Money value={invested(history, latest)} />} />
                <Kpi label="Total liabilities" value={<Money value={totals.liabilities} />} />
            </KpiRow>

            <div className={styles.charts}>
                <section aria-label="Net worth over time" className={styles.chartSection}>
                    <div className={styles.panelHead}>
                        <h2 className={cx(typeStyles.label, styles.panelTitle)}>Net worth</h2>
                        <span className={cx(typeStyles.num, styles.panelNote)}>
                            {formatMonthShort(months[0])} – {formatMonthShort(latest)} · {months.length}{" "}
                            {months.length === 1 ? "month" : "months"}
                        </span>
                    </div>
                    <NetWorthChart
                        months={months}
                        values={months.map((m) => history.totals[m]?.netWorth ?? 0)}
                        range={range}
                    />
                </section>
                {breakdown && (
                    <ClassBreakdown
                        month={latest}
                        classes={breakdown.classes}
                        total={breakdown.total}
                        invested={breakdown.invested}
                    />
                )}
            </div>

            <section aria-label="Balances by month" className={styles.balances}>
                <div className={cx(table.scroll, styles.balanceScroll)}>
                    <table className={styles.balanceTable}>
                        <thead>
                            <tr>
                                <th scope="col" className={cx(typeStyles.label, styles.stickyHead)}>
                                    Account
                                </th>
                                {columns.map((m) => (
                                    <th
                                        key={m}
                                        scope="col"
                                        className={cx(typeStyles.num, styles.monthHead, latestCell(m))}
                                    >
                                        {columnLabel(m)}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        {sections.map((section) => (
                            <tbody key={section.title}>
                                <tr>
                                    <th scope="rowgroup" className={cx(typeStyles.label, styles.sectionHead)}>
                                        {section.title}
                                    </th>
                                    {columns.map((m) => (
                                        <td key={m} className={cx(styles.sectionCell, latestCell(m))} />
                                    ))}
                                </tr>
                                {section.rows.map(({ account, meta, excluded }) => (
                                    <tr
                                        key={account.accountId}
                                        className={cx(styles.balanceRow, excluded && styles.excluded)}
                                    >
                                        <th scope="row" className={styles.stickyCell}>
                                            <div>{account.name}</div>
                                            <div className={styles.meta}>{meta}</div>
                                        </th>
                                        {columns.map((m) => {
                                            const value = history.values[m]?.[account.accountId];
                                            const note = history.notes[m]?.[account.accountId];
                                            return (
                                                <td
                                                    key={m}
                                                    className={cx(typeStyles.num, styles.valueCell, latestCell(m))}
                                                >
                                                    <span className={styles.cellContent}>
                                                        {note && (
                                                            <Toggletip
                                                                label={`Note: ${note}`}
                                                                tip={`Note: ${note}`}
                                                                align="right"
                                                                className={styles.noteTip}
                                                            >
                                                                <span aria-hidden="true" className={styles.noteDot} />
                                                            </Toggletip>
                                                        )}
                                                        {value === undefined ? (
                                                            <span className={styles.none}>—</span>
                                                        ) : (
                                                            <Money value={value} className={styles.figure} />
                                                        )}
                                                    </span>
                                                </td>
                                            );
                                        })}
                                    </tr>
                                ))}
                            </tbody>
                        ))}
                        <tbody>
                            {totalRows.map((row) => (
                                <tr key={row.name} className={cx(styles.totalRow, row.className)}>
                                    <th scope="row" className={styles.stickyCell}>
                                        <span className={styles.totalName}>
                                            {row.name}
                                            {row.tip && (
                                                <Toggletip label={`About ${row.name}`} tip={row.tip}>
                                                    <InfoMark />
                                                </Toggletip>
                                            )}
                                        </span>
                                    </th>
                                    {columns.map((m) => (
                                        <td key={m} className={cx(typeStyles.num, styles.valueCell, latestCell(m))}>
                                            <Money value={row.value(m)} className={styles.figure} />
                                        </td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </section>
        </>
    );
}
