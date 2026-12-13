/** An HTTP error from an app API. `responseBody` holds the body text of the response. */
export class ApiError extends Error {
    constructor(
        message: string,
        public readonly status: number,
        public readonly url: string,
        public readonly responseBody: string,
    ) {
        super(message);
        this.name = "ApiError";
    }
}
