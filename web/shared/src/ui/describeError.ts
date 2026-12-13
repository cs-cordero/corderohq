import { ApiError } from "../apiError";
import { IS_DEV } from "../dev";

/**
 * The text of an error for the user. In dev it also has the status, the URL, the response body, and the
 * stack, to help with a fix.
 */
export function describeError(err: unknown): string {
    if (IS_DEV && err instanceof ApiError) {
        const message = `ApiError ${err.status} ${err.url}\n${err.responseBody || err.message}`;
        return err.stack ? `${message}\n\n${err.stack}` : message;
    }
    if (IS_DEV && err instanceof Error) {
        const message = `${err.name}: ${err.message}`;
        return err.stack ? `${message}\n\n${err.stack}` : message;
    }
    const text = err instanceof Error ? err.message : String(err);
    return `Error: ${text}`;
}
