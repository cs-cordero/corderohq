import { fetchAllCategories, fetchBudget, fetchCategoryGroups, fetchSummary } from "../../api";
import MonthStateTag from "../../components/MonthStateTag";
import MonthStepper from "../../components/MonthStepper";
import PageHeader from "@corderohq/shared/components/PageHeader";
import Money from "../../components/Money";
import { addMonths, currentYearMonth, formatMonthName, formatYearMonth, prevYearMonth } from "../../format";
import { useAsyncData } from "@corderohq/shared/hooks/useAsyncData";
import { useMonthParam } from "../../hooks/useMonthParam";
import typeStyles from "@corderohq/shared/styles/type.module.css";
import { LinkButton } from "@corderohq/shared/ui/Button";
import { cx } from "@corderohq/shared/ui/cx";
import EmptyState from "@corderohq/shared/ui/EmptyState";
import ErrorNotice from "@corderohq/shared/ui/ErrorNotice";
import Kpi, { KpiRow } from "@corderohq/shared/ui/Kpi";
import ProgressBar from "@corderohq/shared/ui/ProgressBar";
import { spentPercent } from "./summary.logic";
import styles from "./SummaryPage.module.css";
import SummaryTable from "./SummaryTable";

async function loadSummary(month: string) {
    const [summary, categories, groups, targets, previousTargets] = await Promise.all([
        fetchSummary(month),
        fetchAllCategories(),
        fetchCategoryGroups(),
        fetchBudget(month),
        fetchBudget(prevYearMonth(month)),
    ]);
    return { summary, categories, groups, targets, previousTargets };
}

export type SummaryData = Awaited<ReturnType<typeof loadSummary>>;

/** The month at a glance: the KPIs, the month progress, and the budget of each category. */
export default function SummaryPage() {
    const [month, setMonth] = useMonthParam();
    const { data, error, reload } = useAsyncData(month, () => loadSummary(month));

    return (
        <div className={styles.page}>
            <PageHeader
                title={formatYearMonth(month)}
                tag={<MonthStateTag month={month} />}
                actions={<MonthStepper value={month} onChange={setMonth} max={addMonths(currentYearMonth(), 12)} />}
            />
            {error !== null && <ErrorNotice error={error} onRetry={() => void reload()} />}
            {data === null ? (
                error === null && <p className={styles.loading}>Loading…</p>
            ) : (
                <SummaryContent month={month} data={data} />
            )}
        </div>
    );
}

function SummaryContent({ month, data }: { month: string; data: SummaryData }) {
    const { summary } = data;
    const query = `?month=${month}`;

    if (summary.categories.length === 0) {
        return (
            <EmptyState
                title={`No budget for ${formatMonthName(month)} yet`}
                text="Plan your income, then give each category an amount."
                actions={
                    <>
                        <LinkButton to={`/allocations${query}`} variant="primary" size="page">
                            Set up allocations
                        </LinkButton>
                        <LinkButton to={`/income${query}`} size="page">
                            Plan income
                        </LinkButton>
                    </>
                }
            />
        );
    }

    const { totals, income } = summary;
    const spent = spentPercent(totals.budgeted, totals.actual);

    return (
        <>
            <KpiRow label="Top line">
                <Kpi label="Planned net income" value={<Money value={income.plannedNetIncome} />} />
                <Kpi label="Budgeted" value={<Money value={totals.budgeted} />} />
                <Kpi
                    label="Left to assign"
                    value={<Money value={income.leftToAssign} />}
                    tone={income.leftToAssign === 0 ? "normal" : "warn"}
                />
                <Kpi
                    label="Remaining"
                    value={<Money value={totals.delta} />}
                    tone={totals.delta < 0 ? "warn" : "normal"}
                />
            </KpiRow>

            <section aria-label="Month progress">
                <ProgressBar
                    look="month"
                    value={spent}
                    label={
                        <span className={typeStyles.label}>
                            Spent <span className={cx(typeStyles.num, styles.progressFigure)}>{spent}%</span> of budget
                        </span>
                    }
                />
            </section>

            <SummaryTable month={month} data={data} />
        </>
    );
}
