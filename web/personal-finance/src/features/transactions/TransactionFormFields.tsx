import { useState } from "react";
import CategorySelect from "../../components/CategorySelect";
import TypeTiles from "../../components/TypeTiles";
import type { Account, Category } from "../../types";
import Button from "@corderohq/shared/ui/Button";
import Field from "@corderohq/shared/ui/Field";
import InlineConfirm from "@corderohq/shared/ui/InlineConfirm";
import MoneyInput from "@corderohq/shared/ui/MoneyInput";
import Select from "@corderohq/shared/ui/Select";
import TextInput from "@corderohq/shared/ui/TextInput";
import { DESCRIPTION_MAX, formProblems, NOTE_MAX, type TransactionForm } from "./transactions.logic";
import styles from "./Transactions.module.css";

interface TransactionFormProps {
    form: TransactionForm;
    onChange: (form: TransactionForm) => void;
    categories: readonly Category[];
    accounts: readonly Account[];
    /** The account of the row in edit. It shows in the list also when it is inactive. */
    storedAccountId?: string;
    /** True when the month of the date is locked and the override is off. */
    locked: boolean;
    /** True to show the problems: the user typed something, or changed a value. */
    showProblems: boolean;
    busy: boolean;
    submitLabel: string;
    busyLabel: string;
    onSubmit: () => void;
    onCancel: () => void;
    /** Only in the edit row. Delete asks first. */
    onDelete?: () => void;
    /** A line under the fields, such as the hint about a refund. */
    hint?: string;
}

/** The fields of a transaction, for the add form and for the edit row. */
export default function TransactionFormFields({
    form,
    onChange,
    categories,
    accounts,
    storedAccountId,
    locked,
    showProblems,
    busy,
    submitLabel,
    busyLabel,
    onSubmit,
    onCancel,
    onDelete,
    hint,
}: TransactionFormProps) {
    const [confirmDelete, setConfirmDelete] = useState(false);
    const update = (change: Partial<TransactionForm>) => onChange({ ...form, ...change });
    const problems = formProblems(form);
    // The list shows the active accounts, and the account of the row when it is inactive.
    const accountOptions = accounts.filter((a) => a.active || a.accountId === storedAccountId);

    return (
        <div className={styles.formBody}>
            <div className={styles.fields}>
                <Field label="Date">
                    <TextInput type="date" value={form.date} onChange={(e) => update({ date: e.target.value })} />
                </Field>
                <Field label="Description" className={styles.wide}>
                    <TextInput
                        placeholder="e.g. Farmers market"
                        maxLength={DESCRIPTION_MAX}
                        value={form.description}
                        onChange={(e) => update({ description: e.target.value })}
                    />
                </Field>
                <Field label="Amount spent">
                    <MoneyInput
                        value={form.amount}
                        onChange={(amount) => update({ amount })}
                        allowNegative
                        allowBlank
                        className={styles.amount}
                    />
                </Field>
                <Field label="Account">
                    <Select value={form.accountId} onChange={(e) => update({ accountId: e.target.value })}>
                        <option value="">No account</option>
                        {accountOptions.map((a) => (
                            <option key={a.accountId} value={a.accountId}>
                                {a.active ? a.name : `${a.name} (inactive)`}
                            </option>
                        ))}
                    </Select>
                </Field>
            </div>
            <div className={styles.fields}>
                <TypeTiles value={form.type} onChange={(type) => update({ type })} className={styles.types} />
                <Field label="Category" className={styles.wide}>
                    <CategorySelect
                        value={form.categoryId}
                        onChange={(categoryId) => update({ categoryId })}
                        categories={categories}
                        type={form.type}
                    />
                </Field>
                <Field label="Note (optional)" className={styles.wide}>
                    <TextInput
                        placeholder="e.g. work trip"
                        maxLength={NOTE_MAX}
                        value={form.note}
                        onChange={(e) => update({ note: e.target.value })}
                    />
                </Field>
            </div>

            {showProblems && problems.length > 0 && (
                <ul className={styles.problems}>
                    {problems.map((p) => (
                        <li key={p}>{p}</li>
                    ))}
                </ul>
            )}
            {locked && <p className={styles.problem}>That month is locked.</p>}

            {confirmDelete && onDelete ? (
                <InlineConfirm
                    label={`Delete ${form.description || "this transaction"}`}
                    text="Delete this transaction? This can't be undone."
                    actionLabel="Delete"
                    busy={busy}
                    busyLabel="Deleting…"
                    onCancel={() => setConfirmDelete(false)}
                    onConfirm={onDelete}
                />
            ) : (
                <div className={styles.formFooter}>
                    {hint && <span className={styles.hint}>{hint}</span>}
                    <div className={styles.formButtons}>
                        {onDelete && (
                            <Button variant="warn" disabled={busy || locked} onClick={() => setConfirmDelete(true)}>
                                Delete
                            </Button>
                        )}
                        <Button onClick={onCancel} disabled={busy}>
                            Cancel
                        </Button>
                        <Button
                            variant="primary"
                            disabled={problems.length > 0 || locked}
                            busy={busy}
                            busyLabel={busyLabel}
                            onClick={onSubmit}
                        >
                            {submitLabel}
                        </Button>
                    </div>
                </div>
            )}
        </div>
    );
}
