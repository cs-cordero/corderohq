import { useEffect, useEffectEvent, useRef, useState } from "react";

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

const _START: LoadState<never> = { data: null, error: null, loading: true };

/**
 * Load the data of a page. The loader runs again when `key` changes, such as a new month. Then the old
 * data goes away at once, because it belongs to the old key. The hook ignores the result of an old
 * request.
 */
export function useAsyncData<T>(key: string | number | boolean, loader: () => Promise<T>): AsyncData<T> {
    const [state, setState] = useState<LoadState<T>>(_START);

    // A new key clears the old data in this render, not in the effect.
    const [loadedKey, setLoadedKey] = useState(key);
    if (key !== loadedKey) {
        setLoadedKey(key);
        setState(_START);
    }

    // Each request has a number. Only the result of the last request changes the state. The state
    // changes only in the callbacks of the request.
    const lastRequest = useRef(0);
    const request = (load: () => Promise<T>): Promise<void> => {
        const id = ++lastRequest.current;
        return load().then(
            (data) => {
                if (id === lastRequest.current) setState({ data, error: null, loading: false });
            },
            (error: unknown) => {
                if (id === lastRequest.current) setState((s) => ({ data: s.data, error, loading: false }));
            },
        );
    };

    const runLoader = useEffectEvent(loader);
    useEffect(() => {
        const id = ++lastRequest.current;
        runLoader().then(
            (data) => {
                if (id === lastRequest.current) setState({ data, error: null, loading: false });
            },
            (error: unknown) => {
                if (id === lastRequest.current) setState((s) => ({ data: s.data, error, loading: false }));
            },
        );
    }, [key]);

    const reload = () => {
        setState((s) => ({ ...s, error: null, loading: true }));
        return request(loader);
    };

    return { ...state, reload };
}
