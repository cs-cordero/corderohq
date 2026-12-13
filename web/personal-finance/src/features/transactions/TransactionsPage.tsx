import { useState } from "react";
import { useAdmin } from "../../admin";
import {
    createTransaction,
    deleteTransactions,
    fetchAllAccounts,
    fetchAllCategories,
    fetchTransactions,
    updateTransaction,
} from "../../api";
import LeaveDialog from "@corderohq/shared/components/LeaveDialog";
import LockedMonthBanner from "../../components/LockedMonthBanner";
import Money from "../../components/Money";
import PageHeader from "@corderohq/shared/components/PageHeader";
import { editability } from "../../editability";
import { currentYearMonth, formatDayShort, formatMonthName, formatYearMonth } from "../../format";
import { useAsyncData } from "@corderohq/shared/hooks/useAsyncData";
import { useLeaveGuard } from "@corderohq/shared/hooks/useLeaveGuard";
import { useMonthParam } from "../../hooks/useMonthParam";
import table from "@corderohq/shared/styles/table.module.css";
import typeStyles from "@corderohq/shared/styles/type.module.css";
import { BUDGET_TREATMENT_LABELS, type Transaction } from "../../types";
import Button, { LinkButton } from "@corderohq/shared/ui/Button";
import { cx } from "@corderohq/shared/ui/cx";
import EmptyState from "@corderohq/shared/ui/EmptyState";
import ErrorNotice from "@corderohq/shared/ui/ErrorNotice";
import Field from "@corderohq/shared/ui/Field";
import Icon from "@corderohq/shared/ui/Icon";
import SegmentedControl from "@corderohq/shared/ui/SegmentedControl";
import Select from "@corderohq/shared/ui/Select";
import Switch from "@corderohq/shared/ui/Switch";
import Tag from "@corderohq/shared/ui/Tag";
import TextInput from "@corderohq/shared/ui/TextInput";
import TransactionFormFields from "./TransactionFormFields";
import {
    addFormDirty,
    changedFields,
    createBody,
    emptyForm,
    type Filters,
    filterRows,
    filtersSet,
    formOf,
    monthOptions,
    NO_FILTERS,
    skipHiddenMatches,
    type SortDir,
    type SortKey,
    sortRows,
    type TransactionForm,
    type TypeFilter,
} from "./transactions.logic";
import styles from "./Transactions.module.css";

async function loadTransactions(month: string) {
    const [transactions, categories, accounts] = await Promise.all([
        fetchTransactions(month),
        fetchAllCategories(),
        fetchAllAccounts(),
    ]);
    return { transactions, categories, accounts };
}

const _TYPES: { value: TypeFilter; label: string }[] = [
    { value: "all", label: "All" },
    { value: "BUDGET_IMPACTING", label: "Budget" },
    { value: "OFF_BUDGET", label: "Off-budget" },
];

/** The first day of a month, or today when the month is the current month. */
function defaultDate(month: string): string {
    const today = new Date().toISOString().slice(0, 10);
    return month === today.slice(0, 7) ? today : `${month}-01`;
}

/** The transactions of one month, with filters, an add form, and an edit row for each transaction. Each change saves at once. */
export default function TransactionsPage() {
    const [month, setMonth] = useMonthParam();
    const { data, error, reload } = useAsyncData(month, () => loadTransactions(month));
    const [filters, setFiltersState] = useState<Filters>(NO_FILTERS);
    const [sort, setSort] = useState<{ key: SortKey; dir: SortDir }>({ key: "date", dir: "desc" });
    const [editing, setEditing] = useState<{ sortId: string; form: TransactionForm } | null>(null);
    const [adding, setAdding] = useState<TransactionForm | null>(null);
    const [movedTo, setMovedTo] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [actionError, setActionError] = useState<unknown>(null);

    const { isAdminUser, adminModeOn } = useAdmin();
    const override = isAdminUser && adminModeOn;
    const monthLocked = editability(month) === "LOCKED" && !override;
    const lockedFor = (date: string) =>
        /^\d{4}-\d{2}/.test(date) && editability(date.slice(0, 7)) === "LOCKED" && !override;

    // A change of a filter closes an open edit row.
    const setFilters = (change: Partial<Filters>) => {
        setFiltersState((f) => ({ ...f, ...change }));
        setEditing(null);
    };

    const editedRow = editing === null ? undefined : data?.transactions.find((t) => t.sortId === editing.sortId);
    const editChanged =
        editing !== null && editedRow !== undefined && Object.keys(changedFields(editing.form, editedRow)).length > 0;
    const guard = useLeaveGuard(editChanged || (adding !== null && addFormDirty(adding)));

    const run = async (action: () => Promise<unknown>, after?: () => void) => {
        setBusy(true);
        setActionError(null);
        try {
            await action();
            after?.();
        } catch (err) {
            setActionError(err);
        } finally {
            setBusy(false);
            await reload();
        }
    };

    const saveEdit = (row: Transaction, form: TransactionForm) =>
        void run(
            () => updateTransaction(row.yearMonth, row.sortId, changedFields(form, row), override),
            () => {
                setEditing(null);
                const newMonth = form.date.slice(0, 7);
                setMovedTo(newMonth !== row.yearMonth ? newMonth : null);
            },
        );

    const add = (form: TransactionForm) =>
        void run(
            () => createTransaction(createBody(form), override),
            () => {
                setAdding(null);
                // After the add, the page goes to the month of the date.
                const newMonth = form.date.slice(0, 7);
                if (newMonth !== month) setMonth(newMonth);
            },
        );

    const months = monthOptions(currentYearMonth(), month);

    return (
        <div className={styles.page}>
            <PageHeader
                title="Transactions"
                actions={
                    <>
                        <LinkButton to="/transactions/import" size="page" icon="upload">
                            Import CSV
                        </LinkButton>
                        <Button
                            variant="primary"
                            size="page"
                            disabled={adding !== null}
                            onClick={() => setAdding(emptyForm(defaultDate(month)))}
                        >
                            Add transaction
                        </Button>
                    </>
                }
            />

            <section aria-label="Filters" className={styles.filters}>
                <Field label="Search" className={styles.search}>
                    <TextInput
                        type="search"
                        placeholder="Description, note or amount"
                        value={filters.search}
                        onChange={(e) => setFilters({ search: e.target.value })}
                    />
                </Field>
                <Field label="Month">
                    <Select
                        value={month}
                        onChange={(e) => {
                            setEditing(null);
                            setMovedTo(null);
                            setMonth(e.target.value);
                        }}
                    >
                        {months.map((m) => (
                            <option key={m} value={m}>
                                {formatYearMonth(m)}
                                {editability(m) === "LOCKED" ? " (locked)" : ""}
                            </option>
                        ))}
                    </Select>
                </Field>
                <Field label="Account">
                    <Select value={filters.accountId} onChange={(e) => setFilters({ accountId: e.target.value })}>
                        <option value="">All accounts</option>
                        {(data?.accounts ?? []).map((a) => (
                            <option key={a.accountId} value={a.accountId}>
                                {a.name}
                            </option>
                        ))}
                    </Select>
                </Field>
                <Field label="Category">
                    <Select value={filters.categoryId} onChange={(e) => setFilters({ categoryId: e.target.value })}>
                        <option value="">All categories</option>
                        {[...(data?.categories ?? [])]
                            .sort((a, b) => a.name.localeCompare(b.name))
                            .map((c) => (
                                <option key={c.categoryId} value={c.categoryId}>
                                    {c.active ? c.name : `${c.name} (deactivated)`}
                                </option>
                            ))}
                    </Select>
                </Field>
                <div className={styles.typeFilter}>
                    <span className={typeStyles.label}>Type</span>
                    <SegmentedControl
                        label="Type"
                        look="joined"
                        options={_TYPES}
                        value={filters.type}
                        onChange={(type) => setFilters({ type })}
                    />
                </div>
                <Switch checked={filters.showSkip} onChange={(showSkip) => setFilters({ showSkip })}>
                    Show Skip
                </Switch>
            </section>

            {adding && data && (
                <section aria-label="New transaction" className={styles.addForm}>
                    <h2 className={styles.formTitle}>New transaction</h2>
                    <TransactionFormFields
                        form={adding}
                        onChange={setAdding}
                        categories={data.categories}
                        accounts={data.accounts}
                        locked={lockedFor(adding.date)}
                        showProblems={addFormDirty(adding)}
                        busy={busy}
                        submitLabel="Add transaction"
                        busyLabel="Adding…"
                        onSubmit={() => add(adding)}
                        onCancel={() => setAdding(null)}
                        hint="Adding a refund? Enter it as a negative amount."
                    />
                </section>
            )}

            <LockedMonthBanner
                month={month}
                message={`${formatMonthName(month)} is locked. Its transactions can only change with the admin override.`}
                overrideMessage="Admin override is on. You can change transactions in this locked month."
            />
            {actionError !== null && <ErrorNotice error={actionError} />}
            {movedTo && (
                <p className={styles.moved}>
                    The transaction moved to {formatYearMonth(movedTo)}.{" "}
                    <button
                        type="button"
                        className={styles.link}
                        onClick={() => {
                            setMovedTo(null);
                            setMonth(movedTo);
                        }}
                    >
                        Go to {formatYearMonth(movedTo)}
                    </button>
                </p>
            )}

            {error !== null && <ErrorNotice error={error} onRetry={() => void reload()} />}
            {data === null
                ? error === null && <p className={styles.loading}>Loading…</p>
                : (() => {
                      const rows = sortRows(filterRows(data.transactions, filters), sort.key, sort.dir);
                      const categoryById = new Map(data.categories.map((c) => [c.categoryId, c]));
                      const accountById = new Map(data.accounts.map((a) => [a.accountId, a]));

                      if (data.transactions.length === 0) {
                          return (
                              <EmptyState
                                  title={`No transactions in ${formatMonthName(month)}`}
                                  text="Import a bank or card CSV, or add one by hand."
                                  actions={
                                      <>
                                          <LinkButton to="/transactions/import" size="page" icon="upload">
                                              Import CSV
                                          </LinkButton>
                                          <Button
                                              variant="primary"
                                              size="page"
                                              onClick={() => setAdding(emptyForm(defaultDate(month)))}
                                          >
                                              Add transaction
                                          </Button>
                                      </>
                                  }
                              />
                          );
                      }

                      if (rows.length === 0) {
                          const chips: string[] = [];
                          if (filters.search.trim() !== "") chips.push(`Search: ${filters.search.trim()}`);
                          if (filters.accountId !== "")
                              chips.push(`Account: ${accountById.get(filters.accountId)?.name ?? ""}`);
                          if (filters.categoryId !== "")
                              chips.push(`Category: ${categoryById.get(filters.categoryId)?.name ?? ""}`);
                          if (filters.type !== "all") chips.push(`Type: ${BUDGET_TREATMENT_LABELS[filters.type]}`);
                          const skipHidden = skipHiddenMatches(data.transactions, filters);
                          if (skipHidden) chips.push("Skip hidden");
                          return (
                              <EmptyState
                                  title="Nothing matches these filters"
                                  text={
                                      <span className={styles.chips}>
                                          {chips.map((chip) => (
                                              <Tag key={chip}>{chip}</Tag>
                                          ))}
                                      </span>
                                  }
                                  actions={
                                      (filtersSet(filters) || skipHidden) && (
                                          <Button
                                              variant="quiet"
                                              onClick={() =>
                                                  setFilters({
                                                      ...NO_FILTERS,
                                                      showSkip: skipHidden || filters.showSkip,
                                                  })
                                              }
                                          >
                                              Clear filters
                                          </Button>
                                      )
                                  }
                              />
                          );
                      }

                      const sortButton = (key: SortKey, label: string) => (
                          <button
                              type="button"
                              className={styles.sort}
                              onClick={() =>
                                  setSort((s) => ({ key, dir: s.key === key && s.dir === "desc" ? "asc" : "desc" }))
                              }
                          >
                              {label}
                              {sort.key === key && (
                                  <Icon name={sort.dir === "desc" ? "arrowDown" : "arrowUp"} size={10} />
                              )}
                          </button>
                      );

                      return (
                          <section aria-label="Transactions" className={styles.tableSection}>
                              <div className={table.scroll}>
                                  <table className={cx(table.table, table.stack, styles.table)}>
                                      <thead>
                                          <tr>
                                              <th
                                                  scope="col"
                                                  className={table.head}
                                                  aria-sort={
                                                      sort.key === "date"
                                                          ? sort.dir === "asc"
                                                              ? "ascending"
                                                              : "descending"
                                                          : undefined
                                                  }
                                              >
                                                  {sortButton("date", "Date")}
                                              </th>
                                              <th scope="col" className={table.head}>
                                                  Description
                                              </th>
                                              <th scope="col" className={table.head}>
                                                  Category
                                              </th>
                                              <th scope="col" className={table.head}>
                                                  Account
                                              </th>
                                              <th scope="col" className={table.head}>
                                                  Type
                                              </th>
                                              <th scope="col" className={table.head}>
                                                  Note
                                              </th>
                                              <th
                                                  scope="col"
                                                  className={cx(table.head, table.num)}
                                                  aria-sort={
                                                      sort.key === "amount"
                                                          ? sort.dir === "asc"
                                                              ? "ascending"
                                                              : "descending"
                                                          : undefined
                                                  }
                                              >
                                                  {sortButton("amount", "Amount")}
                                              </th>
                                              <th scope="col" className={table.head}>
                                                  <span className={typeStyles.srOnly}>Actions</span>
                                              </th>
                                          </tr>
                                      </thead>
                                      <tbody>
                                          {rows.map((row) => {
                                              const category = row.categoryId
                                                  ? categoryById.get(row.categoryId)
                                                  : undefined;
                                              const account = row.accountId
                                                  ? accountById.get(row.accountId)
                                                  : undefined;
                                              const open = editing?.sortId === row.sortId ? editing : null;
                                              const skip = row.budgetTreatment === "SKIP";
                                              return [
                                                  <tr
                                                      key={row.sortId}
                                                      className={cx(
                                                          table.row,
                                                          styles.txRow,
                                                          open && table.selected,
                                                          skip && table.muted,
                                                      )}
                                                  >
                                                      <td className={cx(table.num, styles.txDate)}>
                                                          {formatDayShort(row.transactionDate)}
                                                      </td>
                                                      <th scope="row" className={styles.txDescription}>
                                                          {row.description}
                                                      </th>
                                                      <td
                                                          className={cx(
                                                              styles.txMeta,
                                                              styles.txCategory,
                                                              !category && table.muted,
                                                          )}
                                                      >
                                                          {category
                                                              ? category.active
                                                                  ? category.name
                                                                  : `${category.name} (deactivated)`
                                                              : "—"}
                                                      </td>
                                                      <td
                                                          className={cx(
                                                              styles.txMeta,
                                                              styles.txAccount,
                                                              !account && table.muted,
                                                          )}
                                                      >
                                                          {account?.name ?? "—"}
                                                      </td>
                                                      <td className={cx(styles.txMeta, styles.txType)}>
                                                          {BUDGET_TREATMENT_LABELS[row.budgetTreatment]}
                                                      </td>
                                                      <td className={cx(styles.note, styles.txNote)}>
                                                          {row.note ?? ""}
                                                      </td>
                                                      <td className={cx(table.num, styles.txAmount)}>
                                                          <Money value={row.amount} />
                                                      </td>
                                                      <td className={styles.txActions}>
                                                          <Button
                                                              size="row"
                                                              disabled={monthLocked || busy || open !== null}
                                                              onClick={() =>
                                                                  setEditing({ sortId: row.sortId, form: formOf(row) })
                                                              }
                                                          >
                                                              Edit
                                                          </Button>
                                                      </td>
                                                  </tr>,
                                                  open && (
                                                      <tr key={`${row.sortId}-edit`} className={table.selected}>
                                                          <td colSpan={8} className={styles.editCell}>
                                                              <TransactionFormFields
                                                                  form={open.form}
                                                                  onChange={(form) =>
                                                                      setEditing({ sortId: row.sortId, form })
                                                                  }
                                                                  categories={data.categories}
                                                                  accounts={data.accounts}
                                                                  storedAccountId={row.accountId}
                                                                  locked={lockedFor(open.form.date)}
                                                                  showProblems
                                                                  busy={busy}
                                                                  submitLabel="Save"
                                                                  busyLabel="Saving…"
                                                                  onSubmit={() => saveEdit(row, open.form)}
                                                                  onCancel={() => setEditing(null)}
                                                                  onDelete={() =>
                                                                      void run(
                                                                          () =>
                                                                              deleteTransactions(
                                                                                  [
                                                                                      {
                                                                                          yearMonth: row.yearMonth,
                                                                                          sortId: row.sortId,
                                                                                      },
                                                                                  ],
                                                                                  override,
                                                                              ),
                                                                          () => setEditing(null),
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
                              <div className={styles.footer}>
                                  <span>
                                      Showing {rows.length} of {data.transactions.length} transactions in{" "}
                                      {formatYearMonth(month)}
                                  </span>
                                  <span>Off-budget counts in no category. Skip counts nowhere.</span>
                              </div>
                          </section>
                      );
                  })()}

            <LeaveDialog open={guard.open} onStay={guard.stay} onLeave={guard.leave} />
        </div>
    );
}
