import { describe, expect, it } from "vitest";
import { receiptKeyOf } from "./receipts";

describe("receiptKeyOf", () => {
    it("returns the key after the bucket", () => {
        expect(receiptKeyOf("s3://bucket-1/receipts/2026/a.pdf")).toBe("receipts/2026/a.pdf");
    });
});
