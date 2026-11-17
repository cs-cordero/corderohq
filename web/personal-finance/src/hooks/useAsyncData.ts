import { type DependencyList, useCallback, useEffect, useRef, useState } from "react";

export interface AsyncData<T> {
    data: T | null;
    error: unknown;
    loading: boolean;
    /** Load the data again. The old data stays on the page until the new data arrives. */
    reload: () => Promise<void>;
}

interface LoadState<T> {
    data: T | null;
    error: unknown;
    loading: boolean;
}

/**
 * Load the data of a page. The loader runs again when a value in `deps` changes. Then the old data goes
 * away at once, because it belongs to the old values. The hook ignores the result of an old request.
 */
export function useAsyncData<T>(loader: () => Promise<T>, deps: DependencyList): AsyncData<T> {
    const [state, setState] = useState<LoadState<T>>({ data: null, error: null, loading: true });
    const lastRequest = useRef(0);

    // The caller gives the deps of the loader, as for `useCallback`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const load = useCallback(loader, deps);

    const run = useCallback(
        async (keepData: boolean) => {
            const request = ++lastRequest.current;
            setState((s) => ({ data: keepData ? s.data : null, error: null, loading: true }));
            try {
                const data = await load();
                if (request === lastRequest.current) setState({ data, error: null, loading: false });
            } catch (error) {
                if (request === lastRequest.current) setState((s) => ({ data: s.data, error, loading: false }));
            }
        },
        [load],
    );

    useEffect(() => {
        void run(false);
    }, [run]);

    const reload = useCallback(() => run(true), [run]);

    return { ...state, reload };
}
