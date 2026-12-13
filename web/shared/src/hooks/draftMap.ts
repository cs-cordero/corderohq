// The pure logic of `useDraftMap`. A draft map holds a draft value for each changed row, keyed by a row
// key. A row with no entry has no change. A function here never changes its input map. It returns the
// same map when nothing changes, so that React does not render again.

export type DraftMap<V> = ReadonlyMap<string, V>;

/** Set the draft of one row. */
export function setDraft<V>(drafts: DraftMap<V>, key: string, value: V): DraftMap<V> {
    if (drafts.get(key) === value) return drafts;
    const next = new Map(drafts);
    next.set(key, value);
    return next;
}

/** Remove the draft of one row. The row then shows the server value again. */
export function removeDraft<V>(drafts: DraftMap<V>, key: string): DraftMap<V> {
    if (!drafts.has(key)) return drafts;
    const next = new Map(drafts);
    next.delete(key);
    return next;
}

/** Remove each draft for which `test` returns true. A page uses this after a save step passes. */
export function removeDraftsWhere<V>(drafts: DraftMap<V>, test: (key: string, value: V) => boolean): DraftMap<V> {
    const next = new Map([...drafts].filter(([key, value]) => !test(key, value)));
    return next.size === drafts.size ? drafts : next;
}

/**
 * Move a draft to a new key, and keep its position in the map. A page uses this when a save step gives
 * the real id of a row that had a temporary id.
 */
export function renameDraftKey<V>(drafts: DraftMap<V>, oldKey: string, newKey: string): DraftMap<V> {
    if (!drafts.has(oldKey) || oldKey === newKey) return drafts;
    const entries = [...drafts].filter(([key]) => key !== newKey);
    return new Map(entries.map(([key, value]) => [key === oldKey ? newKey : key, value]));
}
