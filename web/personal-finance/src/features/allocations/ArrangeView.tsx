import { useState } from "react";
import { ApiError } from "@corderohq/shared/apiError";
import {
    createCategory,
    createCategoryGroup,
    deactivateCategory,
    deleteCategoryGroup,
    fetchAllCategories,
    fetchCategoryGroups,
    reactivateCategory,
    renameCategoryGroup,
    reorderCategoriesInGroup,
    reorderCategoryGroups,
    updateCategory,
} from "../../api";
import { currentYearMonth, formatMonthShort, formatYearMonth } from "../../format";
import { useAsyncData } from "@corderohq/shared/hooks/useAsyncData";
import type { Category, CategoryGroup } from "../../types";
import Button from "@corderohq/shared/ui/Button";
import { cx } from "@corderohq/shared/ui/cx";
import ErrorNotice from "@corderohq/shared/ui/ErrorNotice";
import Field from "@corderohq/shared/ui/Field";
import Icon from "@corderohq/shared/ui/Icon";
import InlineConfirm from "@corderohq/shared/ui/InlineConfirm";
import MoneyInput from "@corderohq/shared/ui/MoneyInput";
import MoveButtons from "@corderohq/shared/ui/MoveButtons";
import Select from "@corderohq/shared/ui/Select";
import Switch from "@corderohq/shared/ui/Switch";
import Tag from "@corderohq/shared/ui/Tag";
import TextInput from "@corderohq/shared/ui/TextInput";
import {
    type ArrangeUi,
    categoriesOf,
    deleteGroupText,
    groupVisible,
    moveCategory,
    moveGroup,
    nameTaken,
    sortGroups,
} from "./arrange.logic";
import styles from "./Arrange.module.css";

const _NAME_MAX = 100;

async function loadArrange() {
    const [categories, groups] = await Promise.all([fetchAllCategories(), fetchCategoryGroups()]);
    return { categories, groups };
}

/** The future months of a 409 from a deactivation, or null for any other error. */
function affectedMonthsOf(err: unknown): string[] | null {
    if (!(err instanceof ApiError) || err.status !== 409) return null;
    try {
        const body: unknown = JSON.parse(err.responseBody);
        if (typeof body !== "object" || body === null || !("affectedMonths" in body)) return null;
        const months = body.affectedMonths;
        return Array.isArray(months) ? months.filter((m): m is string => typeof m === "string") : null;
    } catch {
        return null;
    }
}

interface ArrangeViewProps {
    /** The UI state lives in the page, so that the leave guard can see an open form or rename. */
    ui: ArrangeUi;
    setUi: (update: (ui: ArrangeUi) => ArrangeUi) => void;
}

/**
 * Arrange mode: the groups and the categories, with their order, names, and state. Each action calls the
 * API at once, and then the page loads the lists again. There is no save bar in this mode.
 */
export default function ArrangeView({ ui, setUi }: ArrangeViewProps) {
    const { data, error, reload } = useAsyncData("arrange", loadArrange);
    const [busy, setBusy] = useState(false);
    const [actionError, setActionError] = useState<unknown>(null);

    // Run one action, close the form that `after` names, and load the lists again. On an error the form
    // stays open, so the user can correct it.
    const run = async (action: () => Promise<unknown>, after?: (ui: ArrangeUi) => ArrangeUi) => {
        setBusy(true);
        setActionError(null);
        try {
            await action();
            if (after) setUi(after);
        } catch (err) {
            setActionError(err);
        } finally {
            setBusy(false);
            await reload();
        }
    };

    if (data === null) {
        return error === null ? (
            <p className={styles.loading}>Loading…</p>
        ) : (
            <ErrorNotice error={error} onRetry={() => void reload()} />
        );
    }

    const { categories, groups } = data;
    const sorted = sortGroups(groups);
    const movable = sorted.filter((g) => !g.system);
    const inactiveCount = categories.filter((c) => !c.active).length;
    const categoryNames = categories.map((c) => ({ id: c.categoryId, name: c.name }));
    const groupNames = groups.map((g) => ({ id: g.groupId, name: g.name }));

    const form = ui.newCategory;
    // The form can open before the groups load, or after its group is deleted. It then takes the first group.
    const formGroupId =
        form !== null && movable.some((g) => g.groupId === form.groupId) ? form.groupId : (movable[0]?.groupId ?? "");
    const categoryTaken = form !== null && nameTaken(form.name, categoryNames);
    const newGroupTaken = ui.newGroup !== null && nameTaken(ui.newGroup, groupNames);

    return (
        <section aria-label="Arrange categories" className={styles.arrange}>
            {actionError !== null && <ErrorNotice error={actionError} />}

            <div className={styles.toolbar}>
                <div className={styles.toolbarButtons}>
                    <Button
                        variant="primary"
                        onClick={() =>
                            setUi((u) => ({
                                ...u,
                                newGroup: null,
                                newCategory: u.newCategory ?? {
                                    name: "",
                                    groupId: movable[0]?.groupId ?? "",
                                    amount: null,
                                },
                            }))
                        }
                    >
                        New category
                    </Button>
                    <Button onClick={() => setUi((u) => ({ ...u, newCategory: null, newGroup: u.newGroup ?? "" }))}>
                        New group
                    </Button>
                </div>
                <Switch checked={ui.showInactive} onChange={(showInactive) => setUi((u) => ({ ...u, showInactive }))}>
                    Show deactivated ({inactiveCount})
                </Switch>
            </div>

            {form !== null && (
                <section aria-label="New category" className={styles.form}>
                    <h2 className={styles.formTitle}>New category</h2>
                    <div className={styles.formFields}>
                        <Field
                            label="Name"
                            problem={categoryTaken ? "A category with that name already exists." : undefined}
                            className={styles.wide}
                        >
                            <TextInput
                                placeholder="e.g. Pet care"
                                maxLength={_NAME_MAX}
                                value={form.name}
                                onChange={(e) =>
                                    setUi((u) => ({ ...u, newCategory: { ...form, name: e.target.value } }))
                                }
                            />
                        </Field>
                        <Field label="Group" className={styles.wide}>
                            <Select
                                value={formGroupId}
                                onChange={(e) =>
                                    setUi((u) => ({ ...u, newCategory: { ...form, groupId: e.target.value } }))
                                }
                            >
                                {movable.map((g) => (
                                    <option key={g.groupId} value={g.groupId}>
                                        {g.name}
                                    </option>
                                ))}
                            </Select>
                        </Field>
                        <Field label="Monthly amount">
                            <MoneyInput
                                value={form.amount}
                                onChange={(amount) => setUi((u) => ({ ...u, newCategory: { ...form, amount } }))}
                                className={styles.amount}
                            />
                        </Field>
                        <div className={styles.formButtons}>
                            <Button onClick={() => setUi((u) => ({ ...u, newCategory: null }))} disabled={busy}>
                                Cancel
                            </Button>
                            <Button
                                variant="primary"
                                disabled={form.name.trim() === "" || formGroupId === "" || categoryTaken}
                                busy={busy}
                                busyLabel="Adding…"
                                onClick={() =>
                                    void run(
                                        () => createCategory(form.name.trim(), formGroupId, form.amount ?? 0),
                                        (u) => ({ ...u, newCategory: null }),
                                    )
                                }
                            >
                                Add category
                            </Button>
                        </div>
                    </div>
                    <p className={styles.help}>
                        Starts in {formatYearMonth(currentYearMonth())} and carries forward. $0 means no spending
                        planned yet.
                    </p>
                </section>
            )}

            {ui.newGroup !== null && (
                <section aria-label="New group" className={cx(styles.form, styles.formRow)}>
                    <Field
                        label="New group name"
                        problem={newGroupTaken ? "A group with that name already exists." : undefined}
                        className={styles.wide}
                    >
                        <TextInput
                            placeholder="e.g. Savings goals"
                            maxLength={_NAME_MAX}
                            value={ui.newGroup}
                            onChange={(e) => setUi((u) => ({ ...u, newGroup: e.target.value }))}
                        />
                    </Field>
                    <div className={styles.formButtons}>
                        <Button onClick={() => setUi((u) => ({ ...u, newGroup: null }))} disabled={busy}>
                            Cancel
                        </Button>
                        <Button
                            variant="primary"
                            disabled={ui.newGroup.trim() === "" || newGroupTaken}
                            busy={busy}
                            busyLabel="Adding…"
                            onClick={() =>
                                void run(
                                    () => createCategoryGroup((ui.newGroup ?? "").trim()),
                                    (u) => ({ ...u, newGroup: null }),
                                )
                            }
                        >
                            Add group
                        </Button>
                    </div>
                </section>
            )}

            {sorted
                .filter((group) => groupVisible(group, categories, ui.showInactive))
                .map((group) => (
                    <GroupBlock
                        key={group.groupId}
                        group={group}
                        movableIndex={movable.indexOf(group)}
                        movableCount={movable.length}
                        groups={groups}
                        categories={categories}
                        ui={ui}
                        setUi={setUi}
                        busy={busy}
                        run={run}
                        groupNames={groupNames}
                        categoryNames={categoryNames}
                    />
                ))}
        </section>
    );
}

interface BlockProps {
    groups: CategoryGroup[];
    categories: Category[];
    ui: ArrangeUi;
    setUi: ArrangeViewProps["setUi"];
    busy: boolean;
    run: (action: () => Promise<unknown>, after?: (ui: ArrangeUi) => ArrangeUi) => Promise<void>;
    groupNames: { id: string; name: string }[];
    categoryNames: { id: string; name: string }[];
}

interface GroupBlockProps extends BlockProps {
    group: CategoryGroup;
    /** The position among the groups that move, or -1 for a system group. */
    movableIndex: number;
    movableCount: number;
}

/** One group: its header with the group actions, and its categories. */
function GroupBlock(props: GroupBlockProps) {
    const { group, movableIndex, movableCount, groups, categories, ui, setUi, busy, run, groupNames } = props;
    const { groupId, name } = group;
    const inGroup = categoriesOf(groupId, categories);
    const visible = inGroup.filter((c) => ui.showInactive || c.active);
    const visibleIds = visible.map((c) => c.categoryId);
    const hasActive = inGroup.some((c) => c.active);
    const renaming = ui.rename?.kind === "group" && ui.rename.id === groupId ? ui.rename : null;
    const renameTaken = renaming !== null && nameTaken(renaming.name, groupNames, groupId);

    return (
        <div className={styles.group}>
            <div className={styles.groupHeader}>
                {group.system ? (
                    <span className={styles.lock} title="System group">
                        <Icon name="lock" size={12} />
                    </span>
                ) : (
                    <MoveButtons
                        name={name}
                        size="group"
                        upDisabled={busy || movableIndex <= 0}
                        downDisabled={busy || movableIndex >= movableCount - 1}
                        onUp={() => void run(() => reorderCategoryGroups(moveGroup(groups, groupId, -1)))}
                        onDown={() => void run(() => reorderCategoryGroups(moveGroup(groups, groupId, 1)))}
                    />
                )}
                {renaming ? (
                    <div className={styles.rename}>
                        <TextInput
                            size="row"
                            aria-label={`New name for group ${name}`}
                            maxLength={_NAME_MAX}
                            value={renaming.name}
                            invalid={renameTaken}
                            onChange={(e) => setUi((u) => ({ ...u, rename: { ...renaming, name: e.target.value } }))}
                        />
                        <Button
                            size="row"
                            variant="primary"
                            disabled={renaming.name.trim() === "" || renameTaken}
                            busy={busy}
                            onClick={() =>
                                void run(
                                    () => renameCategoryGroup(groupId, renaming.name.trim()),
                                    (u) => ({ ...u, rename: null }),
                                )
                            }
                        >
                            Done
                        </Button>
                        <Button size="row" onClick={() => setUi((u) => ({ ...u, rename: null }))}>
                            Cancel
                        </Button>
                        {renameTaken && <span className={styles.problem}>A group with that name already exists.</span>}
                    </div>
                ) : (
                    <h2 className={styles.groupName}>{name}</h2>
                )}
                {!group.system && (
                    <div className={styles.groupActions}>
                        <Button
                            size="row"
                            disabled={busy}
                            onClick={() =>
                                setUi((u) => ({ ...u, rename: { kind: "group", id: groupId, name }, confirm: null }))
                            }
                        >
                            Rename group
                        </Button>
                        <Button
                            size="row"
                            variant="warn"
                            disabled={busy || hasActive}
                            title={hasActive ? "Move or deactivate its active categories first" : "Delete this group"}
                            onClick={() =>
                                setUi((u) => ({ ...u, confirm: { kind: "deleteGroup", id: groupId }, rename: null }))
                            }
                        >
                            Delete group
                        </Button>
                    </div>
                )}
            </div>

            {ui.confirm?.kind === "deleteGroup" && ui.confirm.id === groupId && (
                <InlineConfirm
                    label={`Delete group ${name}`}
                    text={deleteGroupText(group, categories)}
                    actionLabel="Delete group"
                    busy={busy}
                    busyLabel="Deleting…"
                    onCancel={() => setUi((u) => ({ ...u, confirm: null }))}
                    onConfirm={() =>
                        void run(
                            () => deleteCategoryGroup(groupId),
                            (u) => ({ ...u, confirm: null }),
                        )
                    }
                />
            )}

            {group.system && (
                <p className={styles.systemNote}>
                    System group. It holds deactivated categories whose group was deleted and can't be renamed or
                    deleted.
                </p>
            )}

            {visible.map((category, index) => (
                <CategoryRow
                    key={category.categoryId}
                    {...props}
                    category={category}
                    upDisabled={busy || index === 0}
                    downDisabled={busy || index === visible.length - 1}
                    onMove={(step) =>
                        void run(() =>
                            reorderCategoriesInGroup(
                                groupId,
                                moveCategory(inGroup, visibleIds, category.categoryId, step),
                            ),
                        )
                    }
                />
            ))}
        </div>
    );
}

interface CategoryRowProps extends BlockProps {
    category: Category;
    upDisabled: boolean;
    downDisabled: boolean;
    onMove: (step: -1 | 1) => void;
}

/** One category: its name, and rename, the group select, and deactivate or reactivate. */
function CategoryRow({
    category,
    upDisabled,
    downDisabled,
    onMove,
    groups,
    ui,
    setUi,
    busy,
    run,
    categoryNames,
}: CategoryRowProps) {
    const { categoryId, name, active } = category;
    const renaming = ui.rename?.kind === "category" && ui.rename.id === categoryId ? ui.rename : null;
    const renameTaken = renaming !== null && nameTaken(renaming.name, categoryNames, categoryId);
    const confirm = ui.confirm?.kind === "deactivate" && ui.confirm.id === categoryId ? ui.confirm : null;
    // The group select lists the groups that move. A category in a system group also lists that group.
    const options = sortGroups(groups).filter((g) => !g.system || g.groupId === category.groupId);

    // The first call deactivates a category with no future amounts. For one with future amounts, the
    // server answers 409 with the months, and the confirm then asks for an explanation.
    const deactivate = async (explanation: string) => {
        const months = confirm?.affectedMonths ?? null;
        await run(async () => {
            try {
                await (months === null
                    ? deactivateCategory(categoryId)
                    : deactivateCategory(categoryId, { confirm: true, explanation }));
                setUi((u) => ({ ...u, confirm: null }));
            } catch (err) {
                const affected = affectedMonthsOf(err);
                if (affected === null) throw err;
                setUi((u) => ({ ...u, confirm: { kind: "deactivate", id: categoryId, affectedMonths: affected } }));
            }
        });
    };

    return (
        <>
            <div className={cx(styles.row, !active && styles.inactive)}>
                <MoveButtons
                    name={name}
                    upDisabled={upDisabled}
                    downDisabled={downDisabled}
                    onUp={() => onMove(-1)}
                    onDown={() => onMove(1)}
                />
                <div className={styles.rowName}>
                    {renaming ? (
                        <div className={styles.rename}>
                            <TextInput
                                size="row"
                                aria-label={`New name for ${name}`}
                                maxLength={_NAME_MAX}
                                value={renaming.name}
                                invalid={renameTaken}
                                onChange={(e) =>
                                    setUi((u) => ({ ...u, rename: { ...renaming, name: e.target.value } }))
                                }
                            />
                            <Button
                                size="row"
                                variant="primary"
                                disabled={renaming.name.trim() === "" || renameTaken}
                                busy={busy}
                                onClick={() =>
                                    void run(
                                        () => updateCategory(categoryId, { name: renaming.name.trim() }),
                                        (u) => ({ ...u, rename: null }),
                                    )
                                }
                            >
                                Save
                            </Button>
                            <Button size="row" onClick={() => setUi((u) => ({ ...u, rename: null }))}>
                                Cancel
                            </Button>
                            {renameTaken && (
                                <span className={styles.problem}>A category with that name already exists.</span>
                            )}
                        </div>
                    ) : (
                        <>
                            <span>{name}</span>
                            {!active && (
                                <Tag>
                                    {category.deactivatedYearMonth
                                        ? `Deactivated · ${formatMonthShort(category.deactivatedYearMonth)}`
                                        : "Deactivated"}
                                </Tag>
                            )}
                        </>
                    )}
                </div>
                <div className={styles.rowActions}>
                    {active ? (
                        <>
                            <Button
                                size="row"
                                disabled={busy}
                                onClick={() =>
                                    setUi((u) => ({
                                        ...u,
                                        rename: { kind: "category", id: categoryId, name },
                                        confirm: null,
                                    }))
                                }
                            >
                                Rename
                            </Button>
                            <Select
                                size="row"
                                aria-label={`Group for ${name}`}
                                value={category.groupId}
                                disabled={busy}
                                onChange={(e) =>
                                    void run(() => updateCategory(categoryId, { groupId: e.target.value }))
                                }
                            >
                                {options.map((g) => (
                                    <option key={g.groupId} value={g.groupId}>
                                        {g.name}
                                    </option>
                                ))}
                            </Select>
                            <Button
                                size="row"
                                variant="warn"
                                disabled={busy}
                                onClick={() =>
                                    setUi((u) => ({
                                        ...u,
                                        confirm: { kind: "deactivate", id: categoryId, affectedMonths: null },
                                        rename: null,
                                    }))
                                }
                            >
                                Deactivate
                            </Button>
                        </>
                    ) : (
                        <Button
                            size="row"
                            disabled={busy}
                            onClick={() => void run(() => reactivateCategory(categoryId))}
                        >
                            Reactivate
                        </Button>
                    )}
                </div>
            </div>
            {confirm && (
                <div className={styles.confirm}>
                    <InlineConfirm
                        // A new key when the months arrive, so that the confirm opens again with the
                        // explanation field and takes the focus.
                        key={confirm.affectedMonths === null ? "ask" : "months"}
                        label={`Deactivate ${name}`}
                        text={
                            confirm.affectedMonths === null ? (
                                <>
                                    <span>Deactivate {name}? It won’t appear in new months.</span>
                                    <span className={styles.confirmNote}>
                                        Past and current months keep {name} as they were. You can reactivate it later.
                                    </span>
                                </>
                            ) : (
                                <span>
                                    {name} has an amount set in:{" "}
                                    {confirm.affectedMonths.map((m) => formatYearMonth(m)).join(", ")}. Deactivating
                                    removes them.
                                </span>
                            )
                        }
                        actionLabel="Deactivate"
                        explanation={confirm.affectedMonths !== null}
                        busy={busy}
                        busyLabel="Deactivating…"
                        onCancel={() => setUi((u) => ({ ...u, confirm: null }))}
                        onConfirm={(explanation) => void deactivate(explanation)}
                    />
                </div>
            )}
        </>
    );
}
