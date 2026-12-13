import Button from "@corderohq/shared/ui/Button";
import { cx } from "@corderohq/shared/ui/cx";
import type { LedgerRow } from "../../types";
import { type CellState, selectOptions } from "./LedgerTable";
import {
    COLUMNS,
    EDITABLE_FIELDS,
    type EditableField,
    formatAmount,
    isChanged,
    isEditableField,
    isReceiptUri,
    isSelectKind,
    patientLabel,
    type RowRules,
    sortDate,
    type WorkRow,
} from "./ledger.logic";
import styles from "./Ledger.module.css";

interface LedgerCardsProps extends CellState {
    rows: readonly WorkRow[];
    saved: ReadonlyMap<number, LedgerRow>;
    rules: RowRules;
    /** The key of the row with its form open, or null. */
    openKey: string | null;
    onToggleOpen: (key: string) => void;
    onChange: (key: string, field: EditableField, value: string) => void;
    onRemove: (key: string) => void;
    onOpenReceipt: (uri: string) => void;
}

// The columns of the form: the fields that the page can change.
const _FORM_COLUMNS = COLUMNS.flatMap((column) =>
    isEditableField(column.key) ? [{ ...column, field: column.key }] : [],
);

/** The ledger on a phone: one card for each row. Edit opens a form with every field of the row. */
export default function LedgerCards({
    rows,
    saved,
    rules,
    openKey,
    onToggleOpen,
    onChange,
    onRemove,
    onOpenReceipt,
    problem,
}: LedgerCardsProps) {
    return (
        <section aria-label="Ledger rows" className={styles.cards}>
            {rows.map((row) => {
                const open = openKey === row.key;
                const edited = EDITABLE_FIELDS.some((field) => isChanged(saved, row, field));
                const invalid = EDITABLE_FIELDS.some((field) => problem(row, field) !== null);
                const score = Number.parseFloat(row.dup);
                const meta = [sortDate(row) || "No date", patientLabel(row.patient), row.category]
                    .filter(Boolean)
                    .join(" · ");
                return (
                    <article key={row.key} className={styles.card}>
                        <div className={styles.cardTop}>
                            <div className={styles.cardText}>
                                <span className={styles.cardProvider}>{row.provider || "New row"}</span>
                                {row.description && <span>{row.description}</span>}
                                <span className={cx(styles.num, styles.muted)}>{meta}</span>
                            </div>
                            <span className={cx(styles.num, styles.cardAmount)}>{formatAmount(row.amount) || "—"}</span>
                        </div>
                        <div className={styles.cardTags}>
                            {row.id === null && <span className={styles.tag}>New</span>}
                            {edited && <span className={styles.tag}>Edited</span>}
                            {invalid && <span className={cx(styles.tag, styles.warnTag)}>Needs a fix</span>}
                            {row.reimbursed === "Yes" && (
                                <span className={cx(styles.tag, styles.mutedTag)}>Reimbursed</span>
                            )}
                            {score >= 50 && (
                                <span className={cx(styles.tag, styles.warnTag)}>
                                    {Math.round(score)}% likely duplicate
                                </span>
                            )}
                            <span className={styles.spacer} />
                            <Button
                                disabled={!isReceiptUri(row.receiptS3Uri, rules)}
                                title={row.receiptS3Uri ? "View the receipt" : "No receipt"}
                                onClick={() => onOpenReceipt(row.receiptS3Uri)}
                            >
                                Receipt
                            </Button>
                            <Button aria-expanded={open} onClick={() => onToggleOpen(row.key)}>
                                {open ? "Done" : "Edit"}
                            </Button>
                        </div>
                        {open && (
                            <div className={styles.cardForm}>
                                {_FORM_COLUMNS.map((column) => {
                                    const field = column.field;
                                    const message = problem(row, field);
                                    const className = cx(
                                        styles.formControl,
                                        isChanged(saved, row, field) && styles.changed,
                                        message !== null && styles.invalid,
                                    );
                                    return (
                                        <label key={column.key} className={styles.formField}>
                                            <span className={styles.formLabel}>{column.label}</span>
                                            {isSelectKind(column.kind) ? (
                                                <select
                                                    className={className}
                                                    aria-invalid={message !== null || undefined}
                                                    value={row[field]}
                                                    onChange={(e) => onChange(row.key, field, e.target.value)}
                                                >
                                                    {selectOptions(column, rules).map((option) => (
                                                        <option key={option.value} value={option.value}>
                                                            {option.label}
                                                        </option>
                                                    ))}
                                                </select>
                                            ) : (
                                                <input
                                                    className={className}
                                                    aria-invalid={message !== null || undefined}
                                                    value={row[field]}
                                                    inputMode={column.kind === "money" ? "decimal" : undefined}
                                                    placeholder={column.kind === "date" ? "YYYY-MM-DD" : undefined}
                                                    onChange={(e) => onChange(row.key, field, e.target.value)}
                                                />
                                            )}
                                            {message !== null && <span className={styles.formProblem}>{message}</span>}
                                        </label>
                                    );
                                })}
                                <Button
                                    variant="warn"
                                    className={styles.removeButton}
                                    onClick={() => onRemove(row.key)}
                                >
                                    Delete row
                                </Button>
                            </div>
                        )}
                    </article>
                );
            })}
            {rows.length === 0 && <p className={styles.noRows}>No rows match.</p>}
        </section>
    );
}
