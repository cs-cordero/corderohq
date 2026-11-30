import { useEffect, useEffectEvent, useState } from "react";
import { IS_DEV } from "./dev";
import { describeError } from "./ui/describeError";

type LoadKey = string | number | boolean;

interface LoadOptions<T> {
    /** A new key starts a new request, such as a new month. Null starts no request. */
    key: LoadKey | null;
    fetch: () => Promise<T>;
    /** Called during the render that starts a request, such as to show a loading message. */
    onStart?: () => void;
    onData: (data: T) => void;
    onError: (err: unknown) => void;
}

/**
 * Load the data of an old page when the page opens, and again when `key` changes. The state changes only
 * in the callbacks of the request, so the effect does not set state itself. The hook ignores the result
 * of an old request.
 */
export function useLoad<T>({ key, fetch, onStart, onData, onError }: LoadOptions<T>): void {
    // A new key starts a new request in this render. Set the loading state now, not in the effect.
    const [startedKey, setStartedKey] = useState<LoadKey | null>(null);
    if (key !== startedKey) {
        setStartedKey(key);
        if (key !== null) onStart?.();
    }

    const runFetch = useEffectEvent(fetch);
    const handleData = useEffectEvent(onData);
    const handleError = useEffectEvent(onError);
    useEffect(() => {
        if (key === null) return;
        let ignore = false;
        runFetch().then(
            (data) => {
                if (!ignore) handleData(data);
            },
            (err: unknown) => {
                if (!ignore) handleError(err);
            },
        );
        return () => {
            ignore = true;
        };
    }, [key]);
}

type StatusType = "info" | "success" | "error" | "loading" | "";

interface Status {
    message: string;
    type: StatusType;
}

export function useStatus() {
    const [status, setStatus] = useState<Status>({ message: "", type: "" });

    const showInfo = (message: string) => setStatus({ message, type: "info" });
    const showLoading = (message: string) => setStatus({ message, type: "loading" });
    const showSuccess = (message: string) => setStatus({ message, type: "success" });
    const showError = (err: unknown) => {
        if (IS_DEV) {
            console.error(err);
        }
        setStatus({ message: describeError(err), type: "error" });
        // StatusMessage renders at the top of the page; scroll the viewport up so the
        // user actually sees the error even if they triggered it while scrolled down.
        if (typeof window !== "undefined") {
            window.scrollTo({ top: 0, behavior: "smooth" });
        }
    };
    const clear = () => setStatus({ message: "", type: "" });

    return { status, showInfo, showLoading, showSuccess, showError, clear };
}
