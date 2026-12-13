import { cx } from "@corderohq/shared/ui/cx";
import type { LedgerRow } from "../../types";
import {
    type Column,
    COLUMNS,
    type EditableField,
    type Filters,
    isChanged,
    isNumberKind,
    isReceiptUri,
    isSelectKind,
    patientLabel,
    type RowRules,
    sortDate,
    type SortState,
    type WorkRow,
} from "./ledger.logic";
import styles from "./Ledger.module.css";

export interface CellState {
    /** The problem of the cell, from the page check or from the last save. Null when it has none. */
    problem: (row: WorkRow, field: EditableField) => string | null;
}

interface LedgerTableProps extends CellState {
    rows: readonly WorkRow[];
    saved: ReadonlyMap<number, LedgerRow>;
    rules: RowRules;
    selected: ReadonlySet<string>;
    onToggleRow: (key: string) => void;
    onToggleAll: () => void;
    sort: SortState;
    onSort: (column: Column) => void;
    filters: Filters;
    onFilter: (column: Column, value: string) => void;
    onChange: (key: string, field: EditableField, value: string) => void;
    onOpenReceipt: (uri: string) => void;
}

/** The options of a select cell or a select filter. */
export function selectOptions(column: Column, rules: RowRules): { value: string; label: string }[] {
    switch (column.kind) {
        case "patient":
            return rules.patients.map((p) => ({ value: p, label: patientLabel(p) }));
        case "category":
            return [{ value: "", label: "—" }, ...rules.categories.map((c) => ({ value: c, label: c }))];
        case "reimbursed":
            return rules.reimbursedValues.map((r) => ({ value: r, label: r }));
        default:
            return [];
    }
}

function Checkbox({ checked, label, onToggle }: { checked: boolean; label: string; onToggle: () => void }) {
    return <input type="checkbox" className={styles.check} checked={checked} aria-label={label} onChange={onToggle} />;
}

/** The ledger as a table: a sort and a filter on each column, the row selection, and an edit in each cell. */
export default function LedgerTable({
    rows,
    saved,
    rules,
    selected,
    onToggleRow,
    onToggleAll,
    sort,
    onSort,
    filters,
    onFilter,
    onChange,
    onOpenReceipt,
    problem,
}: LedgerTableProps) {
    const allSelected = rows.length > 0 && rows.every((row) => selected.has(row.key));

    return (
        <div className={styles.tableBox}>
            <table className={styles.table}>
                <thead>
                    <tr>
                        <th scope="col" className={cx(styles.head, styles.selectCol)}>
                            <Checkbox checked={allSelected} label="Select all shown rows" onToggle={onToggleAll} />
                        </th>
                        {COLUMNS.map((column) => {
                            const active = sort.key === column.key;
                            const arrow = sort.direction === "asc" ? "↑" : "↓";
                            return (
                                <th
                                    key={column.key}
                                    scope="col"
                                    className={cx(styles.head, isNumberKind(column.kind) && styles.right)}
                                    style={{ minWidth: column.width, width: column.width }}
                                    aria-sort={
                                        active ? (sort.direction === "asc" ? "ascending" : "descending") : "none"
                                    }
                                >
                                    {column.kind === "link" ? (
                                        <span className={styles.headLabel}>{column.label}</span>
                                    ) : (
                                        <button
                                            type="button"
                                            className={cx(styles.sortButton, active && styles.sortActive)}
                                            onClick={() => onSort(column)}
                                        >
                                            {column.label}
                                            <span aria-hidden="true">{active ? arrow : ""}</span>
                                        </button>
                                    )}
                                </th>
                            );
                        })}
                    </tr>
                    <tr>
                        <th className={cx(styles.filterHead, styles.selectCol)} />
                        {COLUMNS.map((column) => (
                            <th key={column.key} className={styles.filterHead}>
                                {column.kind === "link" ? null : isSelectKind(column.kind) ? (
                                    <select
                                        aria-label={`Filter ${column.label}`}
                                        className={cx(styles.filter, filters[column.key] && styles.filterOn)}
                                        value={filters[column.key] ?? ""}
                                        onChange={(e) => onFilter(column, e.target.value)}
                                    >
                                        <option value="">All</option>
                                        {selectOptions(column, rules)
                                            .filter((option) => option.value !== "")
                                            .map((option) => (
                                                <option key={option.value} value={option.value}>
                                                    {option.label}
                                                </option>
                                            ))}
                                    </select>
                                ) : (
                                    <input
                                        aria-label={`Filter ${column.label}`}
                                        className={cx(styles.filter, filters[column.key] && styles.filterOn)}
                                        value={filters[column.key] ?? ""}
                                        placeholder="Filter"
                                        onChange={(e) => onFilter(column, e.target.value)}
                                    />
                                )}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {rows.map((row) => {
                        const isSelected = selected.has(row.key);
                        const rowName = row.id === null ? "new row" : `row ${row.id}`;
                        return (
                            <tr key={row.key} className={cx(isSelected && styles.selectedRow)}>
                                <td className={styles.selectCol}>
                                    <Checkbox
                                        checked={isSelected}
                                        label={`Select ${rowName}`}
                                        onToggle={() => onToggleRow(row.key)}
                                    />
                                </td>
                                {COLUMNS.map((column) => (
                                    <td
                                        key={column.key}
                                        className={cx(styles.cellBox, isNumberKind(column.kind) && styles.right)}
                                    >
                                        <Cell
                                            row={row}
                                            column={column}
                                            rowName={rowName}
                                            saved={saved}
                                            rules={rules}
                                            problem={problem}
                                            onChange={onChange}
                                            onOpenReceipt={onOpenReceipt}
                                        />
                                    </td>
                                ))}
                            </tr>
                        );
                    })}
                </tbody>
            </table>
            {rows.length === 0 && <p className={styles.noRows}>No rows match these filters.</p>}
        </div>
    );
}

interface CellProps extends CellState {
    row: WorkRow;
    column: Column;
    rowName: string;
    saved: ReadonlyMap<number, LedgerRow>;
    rules: RowRules;
    onChange: (key: string, field: EditableField, value: string) => void;
    onOpenReceipt: (uri: string) => void;
}

function Cell({ row, column, rowName, saved, rules, problem, onChange, onOpenReceipt }: CellProps) {
    switch (column.key) {
        case "id":
            return row.id === null ? (
                <span className={cx(styles.static, styles.newMark)}>New</span>
            ) : (
                <span className={cx(styles.static, styles.num)}>{row.id}</span>
            );
        case "sortDate":
            return <span className={cx(styles.static, styles.num)}>{sortDate(row) || "—"}</span>;
        case "dup": {
            const score = Number.parseFloat(row.dup);
            const text = row.dup === "" || Number.isNaN(score) ? "—" : `${Math.round(score)}%`;
            return <span className={cx(styles.static, styles.num, score >= 50 && styles.warnText)}>{text}</span>;
        }
        case "receipt":
            return isReceiptUri(row.receiptS3Uri, rules) ? (
                <button type="button" className={styles.linkButton} onClick={() => onOpenReceipt(row.receiptS3Uri)}>
                    View
                </button>
            ) : null;
        default: {
            const field = column.key;
            const message = problem(row, field);
            const className = cx(
                styles.cell,
                (column.kind === "money" || column.kind === "date") && styles.num,
                isChanged(saved, row, field) && styles.changed,
                message !== null && styles.invalid,
            );
            const label = `${column.label}, ${rowName}`;
            const datePlaceholder = field === "created" ? "Today" : "YYYY-MM-DD";
            const placeholder = column.kind === "date" && row.id === null ? datePlaceholder : undefined;
            if (isSelectKind(column.kind)) {
                return (
                    <select
                        className={className}
                        aria-label={label}
                        aria-invalid={message !== null || undefined}
                        title={message ?? undefined}
                        value={row[field]}
                        onChange={(e) => onChange(row.key, field, e.target.value)}
                    >
                        {selectOptions(column, rules).map((option) => (
                            <option key={option.value} value={option.value}>
                                {option.label}
                            </option>
                        ))}
                    </select>
                );
            }
            return (
                <input
                    className={className}
                    aria-label={label}
                    aria-invalid={message !== null || undefined}
                    title={message ?? undefined}
                    value={row[field]}
                    placeholder={placeholder}
                    onChange={(e) => onChange(row.key, field, e.target.value)}
                />
            );
        }
    }
}
