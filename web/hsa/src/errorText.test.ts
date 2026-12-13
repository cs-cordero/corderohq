import { describe, expect, it } from "vitest";
import { ApiError } from "@corderohq/shared/apiError";
import { errorText } from "./errorText";

describe("errorText", () => {
    it("reads the error of a JSON refusal", () => {
        const err = new ApiError(
            "x",
            422,
            "/api/receipts/analyze",
            JSON.stringify({ error: "The PDF has too many pages" }),
        );
        expect(errorText(err)).toBe("The PDF has too many pages");
    });

    it("reads a plain text refusal", () => {
        const err = new ApiError("x", 413, "/api/uploads", "The largest file that the app accepts is 10 MB");
        expect(errorText(err)).toBe("The largest file that the app accepts is 10 MB");
    });
});
