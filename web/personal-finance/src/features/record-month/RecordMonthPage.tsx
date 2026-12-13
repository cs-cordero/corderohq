import { useState } from "react";
import { fetchAllAccounts, fetchNetWorthHistory, fetchNetWorthMonth, fetchProfile, saveNetWorthMonth } from "../../api";
import LeaveDialog from "@corderohq/shared/components/LeaveDialog";
import Money from "../../components/Money";
import MonthStepper from "../../components/MonthStepper";
import PageHeader from "@corderohq/shared/components/PageHeader";
import SaveBar from "@corderohq/shared/components/SaveBar";
import { currentYearMonth, formatMonthName, formatMonthShort, formatYearMonth } from "../../format";
import { useAsyncData } from "@corderohq/shared/hooks/useAsyncData";
import { useDraftMap } from "@corderohq/shared/hooks/useDraftMap";
import { useLeaveGuard } from "@corderohq/shared/hooks/useLeaveGuard";
import { useMonthParam } from "../../hooks/useMonthParam";
import { useSavedFlash } from "@corderohq/shared/hooks/useSavedFlash";
import table from "@corderohq/shared/styles/table.module.css";
import { type Account, ACCOUNT_TYPE_LABELS, ASSET_CLASS_LABELS, type NetWorthRow } from "../../types";
import { LinkButton } from "@corderohq/shared/ui/Button";
import { cx } from "@corderohq/shared/ui/cx";
import { describeError } from "@corderohq/shared/ui/describeError";
import EmptyState from "@corderohq/shared/ui/EmptyState";
import ErrorNotice from "@corderohq/shared/ui/ErrorNotice";
import Kpi, { KpiRow } from "@corderohq/shared/ui/Kpi";
import MoneyInput from "@corderohq/shared/ui/MoneyInput";
import Tag from "@corderohq/shared/ui/Tag";
import TextInput from "@corderohq/shared/ui/TextInput";
import { ownersText } from "../shared/ownersText";
import {
    cellState,
    type Drafts,
    isRecorded,
    type MonthState,
    monthState,
    noteText,
    previousMonth,
    saveRows,
    valueKey,
} from "./recordMonth.logic";
import styles from "./RecordMonth.module.css";

async function loadMonth(month: string) {
    const [view, accounts, people, history] = await Promise.all([
        fetchNetWorthMonth(month),
        fetchAllAccounts(),
        fetchProfile(),
        fetchNetWorthHistory(),
    ]);
    return { view, accounts, people, history };
}

/** The label of a class in a row. A target date class shows its year. */
function classLabel(assetClass: string, account: Account | undefined): string {
    const label = ASSET_CLASS_LABELS[assetClass] ?? assetClass;
    return assetClass === "target_date" && account?.targetYear ? `${label} (${account.targetYear})` : label;
}

/** Enter the balances of one month. The values collect in a draft, and one save records the month. */
export default function RecordMonthPage() {
    const [month, setMonth] = useMonthParam();
    const { data, error, reload } = useAsyncData(month, () => loadMonth(month));
    const valueDrafts = useDraftMap<number | null>();
    const noteDrafts = useDraftMap<string>();
    const drafts: Drafts = { values: valueDrafts.drafts, notes: noteDrafts.drafts };
    const clear = () => {
        valueDrafts.clear();
        noteDrafts.clear();
    };
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const saved = useSavedFlash();
    const currentMonth = currentYearMonth();

    const state = data ? monthState(data.view, data.accounts, drafts) : null;
    const guard = useLeaveGuard((state?.changes ?? 0) > 0);

    const changeMonth = (next: string) => {
        setMonth(next);
        setSaveError(null);
    };
    // A new month starts with no draft. The leave guard asks first when the draft has changes.
    const [draftMonth, setDraftMonth] = useState(month);
    if (draftMonth !== month) {
        setDraftMonth(month);
        clear();
        saved.dismiss();
    }

    const save = async () => {
        if (!data) return;
        setSaving(true);
        setSaveError(null);
        try {
            await saveNetWorthMonth(month, saveRows(data.view, drafts));
            clear();
            saved.show(`Saved ${formatYearMonth(month)}.`);
        } catch (err) {
            setSaveError(describeError(err));
        } finally {
            setSaving(false);
            await reload();
        }
    };

    return (
        <div className={styles.page}>
            <PageHeader
                title={formatYearMonth(month)}
                back={{ to: "/net-worth", label: "Net Worth" }}
                tag={
                    data &&
                    (isRecorded(data.view) ? (
                        <Tag size="page">Recorded</Tag>
                    ) : (
                        <Tag size="page" tone="accent">
                            Not recorded yet
                        </Tag>
                    ))
                }
                actions={<MonthStepper value={month} onChange={changeMonth} max={currentMonth} />}
            />

            {error !== null && <ErrorNotice error={error} onRetry={() => void reload()} />}
            {data === null && error === null && <p className={styles.loading}>Loading…</p>}

            {data !== null && state !== null && data.view.rows.length === 0 && (
                <EmptyState
                    title="Nothing to record yet"
                    text="Record month lists every active account. Add one, then come back to enter its balance."
                    actions={
                        <LinkButton to="/accounts" variant="primary" size="page">
                            Add account
                        </LinkButton>
                    }
                />
            )}

            {data !== null && state !== null && data.view.rows.length > 0 && (
                <MonthTables
                    month={month}
                    data={data}
                    state={state}
                    drafts={drafts}
                    setValue={valueDrafts.set}
                    setNote={noteDrafts.set}
                    saving={saving}
                />
            )}

            {data !== null && state !== null && data.view.rows.length > 0 && (
                <MonthSaveBar
                    month={month}
                    recorded={isRecorded(data.view)}
                    state={state}
                    hasValues={saveRows(data.view, drafts).length > 0}
                    saving={saving}
                    saveError={saveError}
                    savedMessage={saved.message}
                    onDismissSaved={saved.dismiss}
                    onSave={() => void save()}
                    onDiscard={() => {
                        clear();
                        setSaveError(null);
                    }}
                />
            )}

            <LeaveDialog open={guard.open} onStay={guard.stay} onLeave={guard.leave} />
        </div>
    );
}

type MonthData = Awaited<ReturnType<typeof loadMonth>>;

interface MonthTablesProps {
    month: string;
    data: MonthData;
    state: MonthState;
    drafts: Drafts;
    setValue: (key: string, value: number | null) => void;
    setNote: (accountId: string, note: string) => void;
    saving: boolean;
}

/** The KPIs and the two tables of the month. */
function MonthTables({ month, data, state, drafts, setValue, setNote, saving }: MonthTablesProps) {
    const { view, accounts, people, history } = data;
    const byId = new Map(accounts.map((a) => [a.accountId, a]));
    const before = previousMonth(history, month);
    const netWorth = state.assets - state.liabilities;
    const beforeTotals = before ? history.totals[before] : undefined;
    const sections = [
        { title: "Assets", total: "Total assets", value: state.assets, liability: false },
        { title: "Liabilities", total: "Total liabilities", value: state.liabilities, liability: true },
    ].map((s) => ({
        ...s,
        rows: view.rows.filter((r) => (byId.get(r.accountId)?.liability ?? false) === s.liability),
    }));

    const meta = (account: Account | undefined) => {
        if (!account) return "";
        const parts = [
            ACCOUNT_TYPE_LABELS[account.accountType] ?? account.accountType,
            ownersText(account.owners, people),
        ];
        if (!account.active) parts.push("inactive");
        if (account.excludedFromNetWorth) parts.push("not counted");
        return parts.join(" · ");
    };

    return (
        <>
            <KpiRow label="Top line">
                <Kpi label={`Net worth · ${formatMonthShort(month)}`} value={<Money value={netWorth} />} />
                <Kpi
                    label={before ? `Change vs. ${formatMonthShort(before)}` : "Change vs. last month"}
                    value={beforeTotals ? <Money value={netWorth - beforeTotals.netWorth} sign="always" /> : "—"}
                />
                <Kpi label="Total assets" value={<Money value={state.assets} />} />
                <Kpi label="Total liabilities" value={<Money value={state.liabilities} />} />
            </KpiRow>

            {sections
                .filter((s) => s.rows.length > 0)
                .map((section) => (
                    <section key={section.title} aria-label={section.title} className={styles.section}>
                        <h2 className={styles.sectionTitle}>{section.title}</h2>
                        <div className={table.scroll}>
                            <table className={cx(table.table, table.stack, styles.table)}>
                                <thead>
                                    <tr>
                                        <th scope="col" className={table.head}>
                                            Account
                                        </th>
                                        <th scope="col" className={cx(table.head, styles.classColumn)}>
                                            Asset class
                                        </th>
                                        <th scope="col" className={cx(table.head, table.num, styles.previousColumn)}>
                                            {before ? formatMonthShort(before) : "Previous"}
                                        </th>
                                        <th scope="col" className={cx(table.head, table.num, styles.valueColumn)}>
                                            {formatMonthShort(month)}
                                        </th>
                                        <th scope="col" className={cx(table.head, styles.noteColumn)}>
                                            Note
                                        </th>
                                    </tr>
                                </thead>
                                {section.rows.map((row) => (
                                    <AccountRows
                                        key={row.accountId}
                                        row={row}
                                        account={byId.get(row.accountId)}
                                        meta={meta(byId.get(row.accountId))}
                                        month={month}
                                        previousLabel={before ? formatMonthShort(before) : "Previous"}
                                        drafts={drafts}
                                        setValue={setValue}
                                        setNote={setNote}
                                        saving={saving}
                                    />
                                ))}
                                <tbody>
                                    <tr className={table.total}>
                                        <th scope="row" colSpan={3}>
                                            {section.total}
                                        </th>
                                        <td className={cx(table.num, styles.totalValue)}>
                                            <Money value={section.value} />
                                        </td>
                                        <td className={table.phoneHide} />
                                    </tr>
                                </tbody>
                            </table>
                        </div>
                    </section>
                ))}
        </>
    );
}

interface AccountRowsProps {
    row: NetWorthRow;
    account: Account | undefined;
    meta: string;
    month: string;
    /** The short name of the month before, such as "Oct 2026", for the phone layout. */
    previousLabel: string;
    drafts: Drafts;
    setValue: (key: string, value: number | null) => void;
    setNote: (accountId: string, note: string) => void;
    saving: boolean;
}

/** The rows of one account: one row for each class. The name and the note are on the first row. */
function AccountRows({
    row,
    account,
    meta,
    month,
    previousLabel,
    drafts,
    setValue,
    setNote,
    saving,
}: AccountRowsProps) {
    const name = account?.name ?? "Unknown account";
    return (
        <tbody className={styles.account}>
            {row.classes.map((entry, i) => {
                const key = valueKey(row.accountId, entry.assetClass);
                const cell = cellState(entry, drafts.values.get(key));
                const label = classLabel(entry.assetClass, account);
                return (
                    <tr key={entry.assetClass} className={cx(styles.classRow, i === 0 && styles.firstClassRow)}>
                        <th scope="row" className={cx(styles.accountCell, styles.cAccount)}>
                            {i === 0 && (
                                <>
                                    <div>{name}</div>
                                    <div className={styles.meta}>{meta}</div>
                                </>
                            )}
                        </th>
                        <td className={cx(styles.muted, styles.cClass)}>{label}</td>
                        <td className={cx(table.num, styles.muted, styles.cPrevious)} data-label={previousLabel}>
                            {entry.prefill ? <Money value={entry.prefill.value} /> : "—"}
                        </td>
                        <td className={cx(styles.valueCell, styles.cValue)}>
                            <MoneyInput
                                size="row"
                                aria-label={`${name} ${label} for ${formatMonthName(month)}`}
                                className={styles.amount}
                                allowBlank
                                value={cell.value}
                                placeholder={cell.placeholder}
                                changed={cell.typed}
                                disabled={saving}
                                onChange={(value) => setValue(key, value)}
                            />
                            {cell.carriedFrom && (
                                <div className={styles.carried}>Carried from {formatMonthShort(cell.carriedFrom)}</div>
                            )}
                        </td>
                        <td className={styles.cNote}>
                            {i === 0 && (
                                <TextInput
                                    size="row"
                                    aria-label={`Note for ${name}`}
                                    placeholder="Optional"
                                    maxLength={1000}
                                    value={noteText(row, drafts)}
                                    disabled={saving}
                                    onChange={(e) => setNote(row.accountId, e.target.value)}
                                />
                            )}
                        </td>
                    </tr>
                );
            })}
        </tbody>
    );
}

interface MonthSaveBarProps {
    month: string;
    recorded: boolean;
    state: MonthState;
    /** False when the request would hold nothing. */
    hasValues: boolean;
    saving: boolean;
    saveError: string | null;
    savedMessage: string | null;
    onDismissSaved: () => void;
    onSave: () => void;
    onDiscard: () => void;
}

/**
 * The save bar. A month that is not recorded always shows it, and Save records the month with the carried
 * values, also with no typed value. A recorded month shows it only for a change.
 */
function MonthSaveBar({
    month,
    recorded,
    state,
    hasValues,
    saving,
    saveError,
    savedMessage,
    onDismissSaved,
    onSave,
    onDiscard,
}: MonthSaveBarProps) {
    let status: string;
    if (saveError !== null) status = saveError;
    else if (recorded) status = "Ready to save";
    else if (state.carried > 0) {
        status = `${state.carried} ${state.carried === 1 ? "value" : "values"} will carry forward from earlier months`;
    } else status = "Every value entered";

    const summary = recorded ? undefined : `${state.entered} ${state.entered === 1 ? "value" : "values"} entered`;

    return (
        <SaveBar
            count={recorded ? state.changes : 0}
            summary={summary}
            status={status}
            statusTone={saveError !== null ? "error" : "normal"}
            saveLabel={recorded ? "Save changes" : `Save ${formatMonthName(month)}`}
            onSave={onSave}
            onDiscard={onDiscard}
            saving={saving}
            saveDisabled={!hasValues || (recorded && state.changes === 0)}
            savedMessage={savedMessage}
            onDismissSaved={onDismissSaved}
        />
    );
}
