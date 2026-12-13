import { ApiError } from "@corderohq/shared/apiError";
import { describeError } from "@corderohq/shared/ui/describeError";
import { isObject } from "@corderohq/shared/validate";

/**
 * The text of an error for the page. A refusal of the HSA API (a 4xx) has a message for the user: a JSON body with
 * `error`, or plain text. Any other error gets the general text of `describeError`.
 */
export function errorText(err: unknown): string {
    if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.responseBody) {
        try {
            const body: unknown = JSON.parse(err.responseBody);
            if (isObject(body) && typeof body.error === "string") return body.error;
        } catch {
            return err.responseBody;
        }
    }
    return describeError(err);
}
