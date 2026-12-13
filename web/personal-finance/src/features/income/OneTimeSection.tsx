import { createOneTimeIncome, deleteOneTimeIncome, updateOneTimeIncome } from "../../api";
import DeductionRows from "../../components/DeductionRows";
import Money from "../../components/Money";
import { formatMonthShort, formatYearMonth } from "../../format";
import table from "@corderohq/shared/styles/table.module.css";
import typeStyles from "@corderohq/shared/styles/type.module.css";
import type { OneTimeIncome } from "../../types";
import Button from "@corderohq/shared/ui/Button";
import { cx } from "@corderohq/shared/ui/cx";
import Field from "@corderohq/shared/ui/Field";
import InlineConfirm from "@corderohq/shared/ui/InlineConfirm";
import MoneyInput from "@corderohq/shared/ui/MoneyInput";
import Select from "@corderohq/shared/ui/Select";
import TextInput from "@corderohq/shared/ui/TextInput";
import { fieldProblems, LABEL_MAX, netOf } from "./income.logic";
import styles from "./Income.module.css";
import type { IncomeContext, OneTimeForm } from "./incomeUi";

const _MAX_EXPLANATION = 1000;

/** The one-time incomes of the month. Each action saves at once. */
export default function OneTimeSection({ ctx }: { ctx: IncomeContext }) {
    const { month, income, editable, busy, ui, setUi, run, override } = ctx;
    const canAct = editable && !busy;
    const items = income.oneTime;

    return (
        <section aria-label="One-time income" className={styles.oneTime}>
            <div className={styles.sectionHeader}>
                <h2 className={styles.cardName}>One-time income</h2>
                <span className={styles.owners}>{formatYearMonth(month)} only</span>
            </div>
            {items.length === 0 ? (
                <p className={styles.cardNote}>
                    No one-time income this month. Use “Add one-time income” for a bonus, a tax refund, a third
                    paycheck, or other extra money you want to budget.
                </p>
            ) : (
                <div className={table.scroll}>
                    <table className={cx(table.table, table.stack, styles.oneTimeTable)}>
                        <thead>
                            <tr>
                                <th scope="col" className={table.head}>
                                    Label
                                </th>
                                <th scope="col" className={table.head}>
                                    Source
                                </th>
                                <th scope="col" className={cx(table.head, table.num)}>
                                    Gross
                                </th>
                                <th scope="col" className={cx(table.head, table.num)}>
                                    Deductions
                                </th>
                                <th scope="col" className={cx(table.head, table.num)}>
                                    Net
                                </th>
                                <th scope="col" className={table.head}>
                                    <span className={typeStyles.srOnly}>Actions</span>
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            {items.map((item) => {
                                const id = item.plannedIncomeId;
                                const deductions = item.deductions.reduce((sum, d) => sum + d.amount, 0);
                                return [
                                    <tr key={id} className={cx(table.row, styles.oneTimeRow)}>
                                        <th scope="row" className={styles.otLabel}>
                                            {item.label}
                                        </th>
                                        <td
                                            className={cx(styles.otSource, !item.sourceLabel && table.muted)}
                                            data-label="Source"
                                        >
                                            {item.sourceLabel ?? "—"}
                                        </td>
                                        <td className={cx(table.num, styles.otGross)} data-label="Gross">
                                            <Money value={item.gross} />
                                        </td>
                                        <td className={cx(table.num, styles.otDeductions)} data-label="Deductions">
                                            <Money value={deductions} />
                                        </td>
                                        <td className={cx(table.num, styles.otNet)}>
                                            <Money value={item.net} />
                                        </td>
                                        <td className={styles.otActions}>
                                            <div className={styles.rowActions}>
                                                <Button
                                                    size="row"
                                                    disabled={!canAct}
                                                    onClick={() =>
                                                        setUi((u) => ({
                                                            ...u,
                                                            oneTime: {
                                                                plannedIncomeId: id,
                                                                label: item.label,
                                                                incomeSourceId: item.incomeSourceId ?? "",
                                                                gross: item.gross,
                                                                deductions: item.deductions.map((d) => ({ ...d })),
                                                                explanation: "",
                                                            },
                                                        }))
                                                    }
                                                >
                                                    Edit
                                                </Button>
                                                <Button
                                                    size="row"
                                                    variant="warn"
                                                    disabled={!canAct}
                                                    onClick={() => setUi((u) => ({ ...u, removeOneTime: id }))}
                                                >
                                                    Remove
                                                </Button>
                                            </div>
                                        </td>
                                    </tr>,
                                    ui.removeOneTime === id && (
                                        <tr key={`${id}-confirm`} className={styles.confirmRow}>
                                            <td colSpan={6}>
                                                <InlineConfirm
                                                    label={`Remove ${item.label}`}
                                                    text={`Remove ${item.label} from ${formatYearMonth(month)}?`}
                                                    actionLabel="Remove"
                                                    explanation
                                                    busy={busy}
                                                    busyLabel="Removing…"
                                                    onCancel={() => setUi((u) => ({ ...u, removeOneTime: null }))}
                                                    onConfirm={(explanation) =>
                                                        void run(
                                                            () => deleteOneTimeIncome(month, id, explanation, override),
                                                            (u) => ({ ...u, removeOneTime: null }),
                                                        )
                                                    }
                                                />
                                            </td>
                                        </tr>
                                    ),
                                ];
                            })}
                        </tbody>
                    </table>
                </div>
            )}
        </section>
    );
}

/** The form of a new one-time income, or of the edit of one. It saves at once. */
export function OneTimeFormPanel({ ctx, form }: { ctx: IncomeContext; form: OneTimeForm }) {
    const { month, sources, busy, setUi, run, override } = ctx;
    const update = (change: Partial<OneTimeForm>) =>
        setUi((u) => ({ ...u, oneTime: u.oneTime && { ...u.oneTime, ...change } }));
    const problems = fieldProblems(form);
    const isNew = form.plannedIncomeId === null;
    // The select lists the active sources, and the source of the income in edit.
    const options = sources.filter((s) => s.active || s.incomeSourceId === form.incomeSourceId);

    const value: OneTimeIncome = {
        label: form.label.trim(),
        gross: form.gross,
        deductions: form.deductions.map((d) => ({ ...d, label: d.label.trim() })),
    };
    if (form.incomeSourceId !== "") value.incomeSourceId = form.incomeSourceId;
    const explanation = form.explanation.trim();

    const submit = () =>
        void run(
            () =>
                form.plannedIncomeId === null
                    ? createOneTimeIncome(month, value, explanation, override)
                    : updateOneTimeIncome(month, form.plannedIncomeId, value, explanation, override),
            (u) => ({ ...u, oneTime: null }),
        );

    return (
        <section aria-label="One-time income" className={styles.form}>
            <h2 className={styles.formTitle}>One-time income for {formatYearMonth(month)}</h2>
            <div className={styles.formFields}>
                <Field label="Label" className={styles.wide}>
                    <TextInput
                        placeholder="e.g. Year-end bonus"
                        maxLength={LABEL_MAX}
                        value={form.label}
                        onChange={(e) => update({ label: e.target.value })}
                    />
                </Field>
                <Field label="Income source (optional)" className={styles.wide}>
                    <Select value={form.incomeSourceId} onChange={(e) => update({ incomeSourceId: e.target.value })}>
                        <option value="">None</option>
                        {options.map((s) => (
                            <option key={s.incomeSourceId} value={s.incomeSourceId}>
                                {s.label}
                            </option>
                        ))}
                    </Select>
                </Field>
                <Field label="Gross amount">
                    <MoneyInput
                        value={form.gross}
                        onChange={(gross) => update({ gross: gross ?? 0 })}
                        className={styles.amount}
                    />
                </Field>
            </div>
            <DeductionRows
                deductions={form.deductions}
                onChange={(deductions) => update({ deductions })}
                disabled={busy}
            />
            {problems.length > 0 && (
                <ul className={styles.problems}>
                    {problems.map((p) => (
                        <li key={p}>{p}</li>
                    ))}
                </ul>
            )}
            <div className={styles.formFields}>
                <Field label="Explanation" className={styles.wide}>
                    <TextInput
                        placeholder="Required"
                        maxLength={_MAX_EXPLANATION}
                        value={form.explanation}
                        onChange={(e) => update({ explanation: e.target.value })}
                    />
                </Field>
                <span className={styles.netLine}>
                    Net <Money value={netOf(form)} />
                </span>
                <div className={styles.formButtons}>
                    <Button onClick={() => setUi((u) => ({ ...u, oneTime: null }))} disabled={busy}>
                        Cancel
                    </Button>
                    <Button
                        variant="primary"
                        disabled={problems.length > 0 || explanation === ""}
                        busy={busy}
                        busyLabel="Saving…"
                        onClick={submit}
                    >
                        {isNew ? `Add to ${formatMonthShort(month).slice(0, 3)}` : "Save"}
                    </Button>
                </div>
            </div>
        </section>
    );
}
