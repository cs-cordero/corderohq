import CarryMarker from "../../components/CarryMarker";
import Money from "../../components/Money";
import { currentYearMonth } from "../../format";
import table from "@corderohq/shared/styles/table.module.css";
import typeStyles from "@corderohq/shared/styles/type.module.css";
import type { SummaryCategory } from "../../types";
import { cx } from "@corderohq/shared/ui/cx";
import ProgressBar from "@corderohq/shared/ui/ProgressBar";
import { carryMarker } from "../shared/carryMarker";
import { groupCategories } from "../shared/groupCategories";
import { sumRows, type Totals } from "./summary.logic";
import type { SummaryData } from "./SummaryPage";
import styles from "./SummaryPage.module.css";

/** The budget of each category, in its group, then the totals and the off-budget money. */
export default function SummaryTable({ month, data }: { month: string; data: SummaryData }) {
    const { summary, categories, groups, targets, previousTargets } = data;
    const buckets = groupCategories(summary.categories, categories, groups);
    const categoryById = new Map(categories.map((c) => [c.categoryId, c]));
    const targetById = new Map(targets.map((t) => [t.categoryId, t]));
    const previousById = new Map(previousTargets.map((t) => [t.categoryId, t]));
    const future = month > currentYearMonth();

    return (
        <section aria-label="Categories" className={table.scroll}>
            <table className={cx(table.table, table.stack, styles.table)}>
                <colgroup>
                    <col />
                    <col className={styles.numColumn} />
                    <col className={styles.numColumn} />
                    <col className={styles.numColumn} />
                    <col className={styles.barColumn} />
                </colgroup>
                <thead>
                    <tr>
                        <th scope="col" className={table.head}>
                            Category
                        </th>
                        <th scope="col" className={cx(table.head, table.num)}>
                            Budgeted
                        </th>
                        <th scope="col" className={cx(table.head, table.num)}>
                            Actual
                        </th>
                        <th scope="col" className={cx(table.head, table.num)}>
                            Remaining
                        </th>
                        <th scope="col" className={table.head}>
                            <span className={typeStyles.srOnly}>Share of budget spent</span>
                        </th>
                    </tr>
                </thead>
                {buckets.map(({ group, rows }) => (
                    <tbody key={group?.groupId ?? "ungrouped"}>
                        <tr className={cx(table.group, styles.groupRow)}>
                            <th scope="rowgroup" className={styles.nameCell}>
                                {group?.name ?? "Ungrouped"}
                            </th>
                            <TotalCells totals={sumRows(rows)} />
                            <td className={table.phoneHide} />
                        </tr>
                        {rows.map((row) => {
                            const marker = carryMarker(
                                targetById.get(row.categoryId),
                                previousById.get(row.categoryId),
                                future,
                            );
                            return (
                                <tr key={row.categoryId} className={cx(table.row, styles.categoryRow)}>
                                    <th scope="row" className={styles.nameCell}>
                                        <CategoryName
                                            row={row}
                                            inactive={categoryById.get(row.categoryId)?.active === false}
                                        />
                                    </th>
                                    <td className={cx(table.num, styles.budgetCell)} data-label="Budget">
                                        {marker && <CarryMarker kind={marker} />}
                                        <Money value={row.budgeted} />
                                    </td>
                                    <td className={cx(table.num, styles.actualCell, row.actual === 0 && table.muted)}>
                                        {row.actual === 0 ? "—" : <Money value={row.actual} />}
                                    </td>
                                    <td
                                        className={cx(table.num, styles.remainingCell, row.delta < 0 && table.warn)}
                                        data-label="Left"
                                    >
                                        <Money value={row.delta} />
                                    </td>
                                    <td className={styles.barCell}>
                                        <ProgressBar
                                            value={row.budgeted === 0 ? 0 : (row.actual / row.budgeted) * 100}
                                            tone={row.delta < 0 ? "warn" : "accent"}
                                        />
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                ))}
                <tbody>
                    <tr className={cx(table.total, styles.totalRow)}>
                        <th scope="row" className={styles.nameCell}>
                            Total
                        </th>
                        <TotalCells totals={summary.totals} warnWhenNegative labelled />
                        <td className={table.phoneHide} />
                    </tr>
                    {/* Off-budget money is not in the Total, so the Total shows no false overspend. The last
                        row adds it back, to show all the money spent. */}
                    {/* On a phone these two rows show only the Actual, as in the mockup. */}
                    <tr className={table.extra}>
                        <th scope="row">Off-budget</th>
                        <td className={cx(table.num, table.phoneHide)}>
                            <Money value={0} />
                        </td>
                        <td className={table.num}>
                            <Money value={summary.offBudget.actual} />
                        </td>
                        <td className={table.phoneHide} />
                        <td className={table.phoneHide} />
                    </tr>
                    <tr className={cx(table.extra, styles.grandTotalRow)}>
                        <th scope="row">Total + off-budget</th>
                        <td className={cx(table.num, table.phoneHide)}>
                            <Money value={summary.totalsWithOffBudget.budgeted} />
                        </td>
                        <td className={table.num}>
                            <Money value={summary.totalsWithOffBudget.actual} />
                        </td>
                        <td className={table.phoneHide} />
                        <td className={table.phoneHide} />
                    </tr>
                </tbody>
            </table>
        </section>
    );
}

/**
 * The Budgeted, Actual, and Remaining cells of a group header row or of the Total row. With `labelled`, each
 * cell shows its column name on a phone.
 */
function TotalCells({
    totals,
    warnWhenNegative = false,
    labelled = false,
}: {
    totals: Totals;
    warnWhenNegative?: boolean;
    labelled?: boolean;
}) {
    return (
        <>
            <td className={cx(table.num, styles.budgetCell)} data-label={labelled ? "Budgeted" : undefined}>
                <Money value={totals.budgeted} />
            </td>
            <td className={cx(table.num, styles.actualCell)} data-label={labelled ? "Actual" : undefined}>
                <Money value={totals.actual} />
            </td>
            <td
                className={cx(table.num, styles.remainingCell, warnWhenNegative && totals.delta < 0 && table.warn)}
                data-label={labelled ? "Remaining" : undefined}
            >
                <Money value={totals.delta} />
            </td>
        </>
    );
}

/**
 * The name of a category. A name from before a rename shows the new name after it. An inactive category
 * shows "(deactivated)".
 */
function CategoryName({ row, inactive }: { row: SummaryCategory; inactive: boolean }) {
    if (row.historicalName) {
        return (
            <>
                {row.historicalName}
                <span className={styles.renamed}>(renamed to: {row.name})</span>
            </>
        );
    }
    return (
        <>
            {row.name}
            {inactive && <span className={styles.nameNote}> (deactivated)</span>}
        </>
    );
}
