import { useCallback, useMemo, useState } from "react";
import { type DraftMap, removeDraft, removeDraftsWhere, renameDraftKey, setDraft } from "./draftMap";

export interface DraftMapState<V> {
    drafts: DraftMap<V>;
    set: (key: string, value: V) => void;
    remove: (key: string) => void;
    removeWhere: (test: (key: string, value: V) => boolean) => void;
    renameKey: (oldKey: string, newKey: string) => void;
    clear: () => void;
}

/**
 * Hold a draft value for each changed row of a page. Allocations, Income, and Record month use it. The
 * pending changes are the entries of the map. `draftMap.ts` holds the logic.
 */
export function useDraftMap<V>(): DraftMapState<V> {
    const [drafts, setDrafts] = useState<DraftMap<V>>(() => new Map());

    const set = useCallback((key: string, value: V) => setDrafts((d) => setDraft(d, key, value)), []);
    const remove = useCallback((key: string) => setDrafts((d) => removeDraft(d, key)), []);
    const removeWhere = useCallback(
        (test: (key: string, value: V) => boolean) => setDrafts((d) => removeDraftsWhere(d, test)),
        [],
    );
    const renameKey = useCallback(
        (oldKey: string, newKey: string) => setDrafts((d) => renameDraftKey(d, oldKey, newKey)),
        [],
    );
    const clear = useCallback(() => setDrafts((d) => (d.size === 0 ? d : new Map())), []);

    return useMemo(
        () => ({ drafts, set, remove, removeWhere, renameKey, clear }),
        [drafts, set, remove, removeWhere, renameKey, clear],
    );
}
