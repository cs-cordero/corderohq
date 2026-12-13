import { useState } from "react";
import {
    createAccount,
    deactivateAccount,
    fetchAllAccounts,
    fetchProfile,
    reactivateAccount,
    reorderAccounts,
    updateAccount,
} from "../../api";
import LeaveDialog from "@corderohq/shared/components/LeaveDialog";
import PageHeader from "@corderohq/shared/components/PageHeader";
import SaveBar from "@corderohq/shared/components/SaveBar";
import { formatMonthShort } from "../../format";
import { useAsyncData } from "@corderohq/shared/hooks/useAsyncData";
import { useLeaveGuard } from "@corderohq/shared/hooks/useLeaveGuard";
import { useSavedFlash } from "@corderohq/shared/hooks/useSavedFlash";
import table from "@corderohq/shared/styles/table.module.css";
import {
    ACCOUNT_TYPE_LABELS,
    CASH_FLOW_ROLE_LABELS,
    CASH_FLOW_ROLES,
    DEFAULT_CASH_FLOW_ROLES,
    type Person,
} from "../../types";
import Button from "@corderohq/shared/ui/Button";
import { cx } from "@corderohq/shared/ui/cx";
import { describeError } from "@corderohq/shared/ui/describeError";
import EmptyState from "@corderohq/shared/ui/EmptyState";
import ErrorNotice from "@corderohq/shared/ui/ErrorNotice";
import MoveButtons from "@corderohq/shared/ui/MoveButtons";
import Switch from "@corderohq/shared/ui/Switch";
import Tag from "@corderohq/shared/ui/Tag";
import { ownersText } from "../shared/ownersText";
import AccountEditPanel from "./AccountEditPanel";
import {
    accountChanged,
    type AccountDraft,
    accountProblem,
    classText,
    changeCount,
    draftOf,
    emptyForm,
    isLiability,
    lastFourText,
    loanText,
    moveAccount,
    orderIds,
    savedText,
    saveSteps,
    type SaveStep,
} from "./accounts.logic";
import styles from "./Accounts.module.css";

async function loadAccounts() {
    const [accounts, people] = await Promise.all([fetchAllAccounts(), fetchProfile()]);
    return { accounts, people };
}

/** The cash flow role of a draft, as the table shows it. With no role of its own, the default of the type applies. */
function roleText(draft: AccountDraft): string {
    const own = CASH_FLOW_ROLES.find((r) => r === draft.form.cashFlowRole);
    const role = own ?? DEFAULT_CASH_FLOW_ROLES[draft.form.accountType];
    return role ? CASH_FLOW_ROLE_LABELS[role] : "—";
}

/** Send one update, deactivation, or reactivation of the save. */
async function runStep(step: Exclude<SaveStep, { kind: "create" | "reorder" }>): Promise<void> {
    switch (step.kind) {
        case "update":
            await updateAccount(step.accountId, step.body);
            return;
        case "deactivate":
            await deactivateAccount(step.accountId);
            return;
        case "reactivate":
            await reactivateAccount(step.accountId);
            return;
    }
}

/** The accounts and debts of the net worth record. The changes collect in a draft, and the save bar saves them. */
export default function AccountsPage() {
    const { data, error, reload } = useAsyncData("accounts", loadAccounts);
    const [draft, setDraft] = useState<AccountDraft[] | null>(null);
    const [editingKey, setEditingKey] = useState<string | null>(null);
    const [showInactive, setShowInactive] = useState(false);
    const [newCount, setNewCount] = useState(0);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const saved = useSavedFlash();

    const server = data?.accounts ?? [];
    const people: readonly Person[] = data?.people ?? [];
    const drafts = draft ?? draftOf(server);
    const count = changeCount(server, drafts);
    const changed = new Set(drafts.filter((d) => accountChanged(d, server)).map((d) => d.key));
    // Only a changed account can stop the save. A stored account keeps the values that the server took.
    const problems = new Map(drafts.map((d) => [d.key, changed.has(d.key) ? accountProblem(d, drafts) : null]));
    const invalid = [...problems.values()].some((p) => p !== null);
    const guard = useLeaveGuard(count > 0);

    const editing = drafts.find((d) => d.key === editingKey);
    const addingNew = editing !== undefined && editing.accountId === undefined;

    const change = (next: AccountDraft[]) => {
        setDraft(next);
        setSaveError(null);
        saved.dismiss();
    };
    const changeOne = (key: string, update: (d: AccountDraft) => AccountDraft) =>
        change(drafts.map((d) => (d.key === key ? update(d) : d)));

    const addAccount = () => {
        const key = `new-${newCount}`;
        setNewCount((n) => n + 1);
        change([{ key, active: true, form: emptyForm() }, ...drafts]);
        setEditingKey(key);
    };

    const visible = (d: AccountDraft) => d.active || showInactive || d.key === editingKey || changed.has(d.key);
    const visibleKeys = new Set(drafts.filter(visible).map((d) => d.key));

    const save = async () => {
        const steps = saveSteps(server, drafts);
        let working = drafts;
        let ok = false;
        setSaving(true);
        setSaveError(null);
        try {
            for (const step of steps) {
                if (step.kind === "create") {
                    const created = await createAccount(step.body);
                    // The new id goes into the draft at once, so a second Save does not create the account again.
                    working = working.map((d) => (d.key === step.key ? { ...d, accountId: created.accountId } : d));
                    setDraft(working);
                    if (step.budgetFields) await updateAccount(created.accountId, step.budgetFields);
                } else if (step.kind === "reorder") {
                    await reorderAccounts(orderIds(working));
                } else {
                    await runStep(step);
                }
            }
            ok = true;
            saved.show(savedText(count));
        } catch (err) {
            setSaveError(describeError(err));
        } finally {
            await reload();
            setSaving(false);
            if (ok) {
                setDraft(null);
                setEditingKey(null);
            }
        }
    };

    let status = "Ready to save";
    if (saveError !== null) status = saveError;
    else if (invalid) status = "Finish the account outlined above.";
    else if (count === 0) status = "No changes yet";

    const addButton = (
        <Button variant="primary" size="page" onClick={addAccount} disabled={addingNew || saving}>
            Add account
        </Button>
    );

    const renderTable = (title: string, liability: boolean) => {
        const all = drafts.filter((d) => isLiability(d.form.accountType) === liability);
        const rows = all.filter(visible);
        return (
            <section aria-label={title} className={styles.section}>
                <h2 className={styles.sectionTitle}>{title}</h2>
                {rows.length === 0 ? (
                    <p className={styles.emptyTable}>
                        {all.length === 0
                            ? `No ${title.toLowerCase()} yet.`
                            : "Only inactive accounts. Turn on Show inactive."}
                    </p>
                ) : (
                    <div className={table.scroll}>
                        <table className={cx(table.table, table.stack, styles.table)}>
                            <thead>
                                <tr>
                                    <th scope="col" className={cx(table.head, styles.orderColumn)}>
                                        <span className={styles.visuallyHidden}>Order</span>
                                    </th>
                                    <th scope="col" className={table.head}>
                                        Account
                                    </th>
                                    <th scope="col" className={cx(table.head, styles.typeColumn)}>
                                        Type
                                    </th>
                                    <th scope="col" className={cx(table.head, styles.ownersColumn)}>
                                        Owners
                                    </th>
                                    <th scope="col" className={cx(table.head, styles.classesColumn)}>
                                        Asset classes
                                    </th>
                                    <th scope="col" className={cx(table.head, styles.roleColumn)}>
                                        Cash flow
                                    </th>
                                    <th scope="col" className={cx(table.head, styles.editColumn)}>
                                        <span className={styles.visuallyHidden}>Actions</span>
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((d, i) => {
                                    const open = d.key === editingKey;
                                    const isNew = d.accountId === undefined;
                                    const stored = server.find((a) => a.accountId === d.accountId);
                                    const name = d.form.name.trim() || "New account";
                                    const lastFour = lastFourText(d.form);
                                    const loan = loanText(d.form);
                                    const problem = problems.get(d.key) ?? null;
                                    return [
                                        <tr
                                            key={d.key}
                                            className={cx(
                                                table.row,
                                                open && table.selected,
                                                !d.active && table.muted,
                                                problem !== null && !open && styles.problemRow,
                                                styles.accountRow,
                                            )}
                                        >
                                            <td className={styles.cMove}>
                                                <MoveButtons
                                                    name={name}
                                                    onUp={() => change(moveAccount(drafts, d.key, -1, visibleKeys))}
                                                    onDown={() => change(moveAccount(drafts, d.key, 1, visibleKeys))}
                                                    upDisabled={i === 0 || saving}
                                                    downDisabled={i === rows.length - 1 || saving}
                                                />
                                            </td>
                                            <th scope="row" className={styles.cName}>
                                                <div className={styles.nameLine}>
                                                    <span>{name}</span>
                                                    {lastFour && <span className={styles.lastFour}>{lastFour}</span>}
                                                    {d.form.excludedFromNetWorth && <Tag>Excluded</Tag>}
                                                    {!d.active && (
                                                        <Tag>
                                                            {stored?.deactivatedYearMonth && !stored.active
                                                                ? `Inactive since ${formatMonthShort(stored.deactivatedYearMonth)}`
                                                                : "Inactive"}
                                                        </Tag>
                                                    )}
                                                    {changed.has(d.key) && !open && (
                                                        <Tag tone="accent">{isNew ? "New" : "Unsaved"}</Tag>
                                                    )}
                                                </div>
                                                {loan && !open && <div className={styles.loanLine}>{loan}</div>}
                                            </th>
                                            <td className={cx(styles.cMeta, styles.cType)}>
                                                {ACCOUNT_TYPE_LABELS[d.form.accountType] ?? d.form.accountType}
                                            </td>
                                            <td className={cx(styles.cMeta, styles.cOwners)}>
                                                {d.form.owners.length > 0 ? ownersText(d.form.owners, people) : "—"}
                                            </td>
                                            <td className={cx(styles.mutedCell, styles.cMeta, styles.cClasses)}>
                                                {classText(d.form)}
                                            </td>
                                            <td className={cx(styles.mutedCell, styles.cMeta, styles.cRole)}>
                                                {roleText(d)}
                                            </td>
                                            <td className={styles.editCell}>
                                                {!open && (
                                                    <Button
                                                        size="row"
                                                        disabled={editingKey !== null || saving}
                                                        onClick={() => setEditingKey(d.key)}
                                                    >
                                                        Edit
                                                    </Button>
                                                )}
                                            </td>
                                        </tr>,
                                        open && (
                                            <tr key={`${d.key}-edit`} className={table.selected}>
                                                <td colSpan={7} className={styles.panelCell}>
                                                    <AccountEditPanel
                                                        draft={d}
                                                        problem={accountProblem(d, drafts)}
                                                        people={people}
                                                        onChange={(form) => changeOne(d.key, (x) => ({ ...x, form }))}
                                                        onToggleActive={() =>
                                                            changeOne(d.key, (x) => ({ ...x, active: !x.active }))
                                                        }
                                                        onRemove={() => {
                                                            change(drafts.filter((x) => x.key !== d.key));
                                                            setEditingKey(null);
                                                        }}
                                                        onDone={() => setEditingKey(null)}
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
    };

    return (
        <div className={styles.page}>
            <PageHeader
                title="Accounts"
                actions={
                    data !== null && (
                        <>
                            <Switch checked={showInactive} onChange={setShowInactive}>
                                Show inactive
                            </Switch>
                            {addButton}
                        </>
                    )
                }
            />

            {error !== null && <ErrorNotice error={error} onRetry={() => void reload()} />}
            {data === null && error === null && <p className={styles.loading}>Loading…</p>}

            {data !== null && drafts.length === 0 && (
                <EmptyState
                    title="No accounts yet"
                    text="Add each bank account, investment, property and debt you want counted in your net worth."
                    actions={addButton}
                />
            )}
            {data !== null && drafts.length > 0 && (
                <>
                    {renderTable("Assets", false)}
                    {renderTable("Liabilities", true)}
                </>
            )}

            <SaveBar
                count={count}
                editing={editingKey !== null}
                summary={count > 0 ? (count === 1 ? "1 change" : `${count} changes`) : undefined}
                status={status}
                statusTone={saveError !== null ? "error" : "normal"}
                saveLabel="Save"
                onSave={() => void save()}
                onDiscard={() => {
                    setDraft(null);
                    setEditingKey(null);
                    setSaveError(null);
                }}
                saving={saving}
                saveDisabled={count === 0 || invalid}
                savedMessage={saved.message}
                onDismissSaved={saved.dismiss}
            />

            <LeaveDialog open={guard.open} onStay={guard.stay} onLeave={guard.leave} />
        </div>
    );
}
