import { describe, expect, it } from "vitest";
import type { Account, IncomeSource, Person } from "../../types";
import { draftOf, ownershipOf, pendingTag, personProblems, savedText, saveSteps } from "./household.logic";

function person(personId: string, name: string, birthYearMonth = "1985-07"): Person {
    return { personId, name, birthYearMonth, createdAt: "", updatedAt: "" };
}

const SERVER = [person("p1", "You"), person("p2", "Spouse", "1986-02")];

function account(accountId: string, name: string, owners: string[], active = true): Account {
    return { accountId, name, owners, active } as Account;
}

function source(incomeSourceId: string, label: string, owners: string[], active = true): IncomeSource {
    return { incomeSourceId, label, owners, active, sortOrder: 0 };
}

describe("saveSteps", () => {
    it("has no step for a draft that matches the server", () => {
        expect(saveSteps(SERVER, draftOf(SERVER))).toEqual([]);
    });

    it("sends the deletes, then the changes, then the new people", () => {
        const draft = [
            { ...draftOf(SERVER)[0], name: " Me " },
            { key: "new-1", name: " Child ", birthYearMonth: "2020-03" },
        ];
        expect(saveSteps(SERVER, draft)).toEqual([
            { kind: "delete", personId: "p2", name: "Spouse" },
            { kind: "update", personId: "p1", name: "Me" },
            { kind: "create", key: "new-1", name: "Child", birthYearMonth: "2020-03" },
        ]);
    });

    it("sends only the changed field, and ignores outer spaces", () => {
        const draft = draftOf(SERVER).map((d) =>
            d.personId === "p2" ? { ...d, name: "Spouse ", birthYearMonth: "1986-03" } : d,
        );
        expect(saveSteps(SERVER, draft)).toEqual([{ kind: "update", personId: "p2", birthYearMonth: "1986-03" }]);
    });

    it("does not create a person again after the create passed", () => {
        const draft = [...draftOf(SERVER), { key: "new-1", personId: "p3", name: "Child", birthYearMonth: "2020-03" }];
        const server = [...SERVER, person("p3", "Child", "2020-03")];
        expect(saveSteps(server, draft)).toEqual([]);
    });
});

describe("pendingTag", () => {
    it("tags a new person and a changed person", () => {
        expect(pendingTag(SERVER, { key: "n", name: "Child", birthYearMonth: "2020-03" })).toBe("New · unsaved");
        expect(pendingTag(SERVER, { ...draftOf(SERVER)[0], birthYearMonth: "1985-08" })).toBe("Changed · unsaved");
        expect(pendingTag(SERVER, draftOf(SERVER)[0])).toBeNull();
    });
});

describe("personProblems", () => {
    const draft = draftOf(SERVER);

    it("needs a name and a birth month", () => {
        expect(personProblems(" ", "", draft, "2026-12")).toEqual({
            name: "Enter a name.",
            birth: "Choose a birth month.",
        });
    });

    it("refuses a name of another person, with no regard to case", () => {
        expect(personProblems("spouse", "1990-01", draft, "2026-12").name).toBe(
            "Someone in the household already has that name.",
        );
        expect(personProblems("SPOUSE", "1986-02", draft, "2026-12", "p2")).toEqual({});
    });

    it("refuses a long name and a future birth month", () => {
        expect(personProblems("x".repeat(101), "2027-01", draft, "2026-12")).toEqual({
            name: "Use at most 100 characters.",
            birth: "The birth month can't be in the future.",
        });
        expect(personProblems("Child", "2026-12", draft, "2026-12")).toEqual({});
    });
});

describe("ownershipOf", () => {
    const accounts = [
        account("a1", "Retirement plan", ["p1"]),
        account("a2", "Old savings", ["p1"], false),
        account("a3", "Checking", ["p1", "p2"]),
        account("a4", "Card", ["p2", "p1"], false),
        account("a5", "Other plan", ["p2"]),
    ];
    const sources = [source("s1", "Employer", ["p1"]), source("s2", "Rental", ["p1", "p2"], false)];

    it("lists the sources, the accounts owned alone, and the count of joint accounts, with inactive ones", () => {
        expect(ownershipOf("p1", accounts, sources)).toEqual({
            sources: "Employer, Rental (joint)",
            accounts: "Retirement plan, Old savings · 2 joint accounts",
            owns: true,
        });
    });

    it("shows only the joint count when the person owns nothing alone", () => {
        const joint = [account("a3", "Checking", ["p1", "p2"])];
        expect(ownershipOf("p2", joint, []).accounts).toBe("1 joint account");
    });

    it("shows None for a person who owns nothing, and for a new person", () => {
        expect(ownershipOf("p9", accounts, sources)).toEqual({ sources: "None", accounts: "None", owns: false });
        expect(ownershipOf(undefined, accounts, sources).owns).toBe(false);
    });
});

describe("savedText", () => {
    it("counts the changes", () => {
        expect(savedText(1)).toBe("Saved 1 change to the household.");
        expect(savedText(3)).toBe("Saved 3 changes to the household.");
    });
});
