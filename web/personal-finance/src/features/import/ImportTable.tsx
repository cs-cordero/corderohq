import { useState } from "react";
import CategorySelect from "../../components/CategorySelect";
import { formatDayShort } from "../../format";
import table from "@corderohq/shared/styles/table.module.css";
import { BUDGET_TREATMENT_LABELS, BUDGET_TREATMENTS, type BudgetTreatment, type Category } from "../../types";
import Button from "@corderohq/shared/ui/Button";
import { cx } from "@corderohq/shared/ui/cx";
import IconButton from "@corderohq/shared/ui/IconButton";
import Pagination from "@corderohq/shared/ui/Pagination";
import Select from "@corderohq/shared/ui/Select";
import TextInput from "@corderohq/shared/ui/TextInput";
import { NOTE_MAX } from "../transactions/transactions.logic";
import {
    acceptBlocked,
    flagOf,
    type FlagKind,
    type ImportRow,
    importAmountText,
    PAGE_SIZE,
    type PairInfo,
    type RowChange,
} from "./import.logic";
import styles from "./Import.module.css";

/**
 * What the table can do. "flags" shows the flag of each row under it. "remove" puts a remove button in
 * the first column. "restore" puts a Restore button there. A "readonly" or "restore" table is muted, and
 * its controls are disabled.
 */
export type TableMode = "flags" | "remove" | "readonly" | "restore";

interface ImportTableProps {
    title: string;
    rows: readonly ImportRow[];
    mode: TableMode;
    /** The text when the table has no rows. */
    emptyText: string;
    /** A line under the title. */
    note?: string;
    categories: readonly Category[];
    overrideOn: boolean;
    pairs: ReadonlyMap<string, PairInfo>;
    onChange: (index: number, change: RowChange) => void;
    onRemove: (index: number) => void;
    onRestore: (index: number) => void;
    onAccept: (index: number, kind: FlagKind) => void;
}

/** One table of the review, with 6 rows on a page. */
export default function ImportTable({
    title,
    rows,
    mode,
    emptyText,
    note,
    categories,
    overrideOn,
    pairs,
    onChange,
    onRemove,
    onRestore,
    onAccept,
}: ImportTableProps) {
    const [pageWanted, setPage] = useState(0);
    // A row that moves to another table can make the last page empty. The table then shows the page before.
    const lastPage = Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1);
    const page = Math.min(pageWanted, lastPage);
    const shown = rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

    const readonly = mode === "readonly" || mode === "restore";
    const firstColumn = mode === "remove" || mode === "restore";
    const columns = firstColumn ? 7 : 6;

    return (
        <section aria-label={title} className={styles.tableSection}>
            <div className={styles.tableHead}>
                <h2 className={styles.tableTitle}>{title}</h2>
                {note && <p className={styles.tableNote}>{note}</p>}
            </div>
            {rows.length === 0 ? (
                <p className={styles.emptyTable}>{emptyText}</p>
            ) : (
                <>
                    <div className={table.scroll}>
                        <table className={cx(table.table, table.stack, styles.table)}>
                            <thead>
                                <tr>
                                    {firstColumn && (
                                        <th scope="col" className={cx(table.head, styles.actionColumn)}>
                                            <span className={styles.visuallyHidden}>
                                                {mode === "restore" ? "Restore" : "Remove"}
                                            </span>
                                        </th>
                                    )}
                                    <th scope="col" className={cx(table.head, styles.dateColumn)}>
                                        Date
                                    </th>
                                    <th scope="col" className={table.head}>
                                        Description
                                    </th>
                                    <th scope="col" className={cx(table.head, table.num, styles.amountColumn)}>
                                        Amount
                                    </th>
                                    <th scope="col" className={cx(table.head, styles.typeColumn)}>
                                        Type
                                    </th>
                                    <th scope="col" className={cx(table.head, styles.controlColumn)}>
                                        Category
                                    </th>
                                    <th scope="col" className={cx(table.head, styles.controlColumn)}>
                                        Note
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {shown.map((row, position) => {
                                    const description = row.transaction.description;
                                    const flag = mode === "flags" ? flagOf(row, overrideOn, pairs) : null;
                                    const blocked = acceptBlocked(row);
                                    const stripe = position % 2 === 1;
                                    return [
                                        <tr
                                            key={row.index}
                                            className={cx(table.row, readonly && table.muted, styles.importRow)}
                                        >
                                            {mode === "remove" && (
                                                <td className={styles.cAction}>
                                                    <IconButton
                                                        icon="close"
                                                        look="muted"
                                                        label={`Remove ${description} from the import`}
                                                        onClick={() => onRemove(row.index)}
                                                    />
                                                </td>
                                            )}
                                            {mode === "restore" && (
                                                <td className={styles.cAction}>
                                                    <Button size="row" onClick={() => onRestore(row.index)}>
                                                        Restore
                                                    </Button>
                                                </td>
                                            )}
                                            <td className={cx(table.num, table.muted, styles.cDate)}>
                                                {formatDayShort(row.transaction.transactionDate)}
                                            </td>
                                            <th scope="row" className={styles.cDescription}>
                                                {description}
                                            </th>
                                            <td className={cx(table.num, styles.cAmount)}>
                                                {importAmountText(row.transaction.amount)}
                                            </td>
                                            <td className={cx(styles.cControl, styles.cType)}>
                                                <Select
                                                    size="row"
                                                    aria-label={`Type for ${description}`}
                                                    value={row.budgetTreatment}
                                                    disabled={readonly}
                                                    onChange={(e) =>
                                                        onChange(row.index, {
                                                            budgetTreatment: e.target.value as BudgetTreatment,
                                                        })
                                                    }
                                                >
                                                    {BUDGET_TREATMENTS.map((t) => (
                                                        <option key={t} value={t}>
                                                            {BUDGET_TREATMENT_LABELS[t]}
                                                        </option>
                                                    ))}
                                                </Select>
                                            </td>
                                            <td className={cx(styles.cControl, styles.cCategory)}>
                                                <CategorySelect
                                                    size="row"
                                                    aria-label={`Category for ${description}`}
                                                    value={row.categoryId}
                                                    onChange={(categoryId) => onChange(row.index, { categoryId })}
                                                    categories={categories}
                                                    type={row.budgetTreatment}
                                                    skipLabel="No category"
                                                    disabled={readonly}
                                                    invalid={!readonly && blocked}
                                                />
                                            </td>
                                            <td className={cx(styles.cControl, styles.cNote)}>
                                                <TextInput
                                                    size="row"
                                                    aria-label={`Note for ${description}`}
                                                    maxLength={NOTE_MAX}
                                                    value={row.note}
                                                    disabled={readonly}
                                                    onChange={(e) => onChange(row.index, { note: e.target.value })}
                                                />
                                            </td>
                                        </tr>,
                                        flag && (
                                            <tr
                                                key={`${row.index}-flag`}
                                                className={cx(styles.flagRow, stripe && styles.stripe)}
                                            >
                                                <td colSpan={columns}>
                                                    <div
                                                        className={cx(
                                                            styles.flag,
                                                            (flag.kind === "lockedMonth" ||
                                                                flag.kind === "needsCategory") &&
                                                                styles.flagWarn,
                                                        )}
                                                    >
                                                        <div className={styles.flagTitle}>{flag.title}</div>
                                                        <div className={styles.flagBody}>
                                                            {flag.detail && (
                                                                <span className={styles.flagDetail}>{flag.detail}</span>
                                                            )}
                                                            <div className={styles.flagButtons}>
                                                                {flag.canAccept && blocked && (
                                                                    <span className={styles.flagHint}>
                                                                        Pick a category first
                                                                    </span>
                                                                )}
                                                                {flag.canAccept && (
                                                                    <Button
                                                                        size="row"
                                                                        className={styles.accept}
                                                                        disabled={blocked}
                                                                        onClick={() => onAccept(row.index, flag.kind)}
                                                                    >
                                                                        Accept
                                                                    </Button>
                                                                )}
                                                                <Button size="row" onClick={() => onRemove(row.index)}>
                                                                    Remove
                                                                </Button>
                                                            </div>
                                                        </div>
                                                    </div>
                                                </td>
                                            </tr>
                                        ),
                                    ];
                                })}
                            </tbody>
                        </table>
                    </div>
                    {rows.length > PAGE_SIZE && (
                        <Pagination
                            page={page}
                            pageSize={PAGE_SIZE}
                            total={rows.length}
                            onPageChange={setPage}
                            label={title}
                        />
                    )}
                </>
            )}
        </section>
    );
}
