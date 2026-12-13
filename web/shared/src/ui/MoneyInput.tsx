import { type ComponentProps, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import typeStyles from "../styles/type.module.css";
import type { ControlSize } from "./Button";
import { cx } from "./cx";
import { useFieldControl } from "./Field";
import {
    applyEdit,
    caretForDigitsRight,
    digitsAfter,
    draftFromPaste,
    draftFromText,
    draftFromValue,
    draftValue,
    finishDraft,
    formatDraft,
    type MoneyDraft,
    type MoneyEdit,
} from "./money";
import styles from "./MoneyInput.module.css";

interface MoneyInputProps extends Omit<
    ComponentProps<"input">,
    "value" | "defaultValue" | "onChange" | "size" | "type" | "inputMode"
> {
    /** The value in millionths of a dollar. Null is an empty box. */
    value: number | null;
    /** Called only when the user changes the value. With `allowBlank` off, the value is never null. */
    onChange: (value: number | null) => void;
    /** True to accept a minus sign. */
    allowNegative?: boolean;
    /**
     * True to let the box be empty, with the value null. If false, an empty box shows a gray 0.00 and its
     * value is 0.
     */
    allowBlank?: boolean;
    /** The fixed text before the number. "" shows no symbol. */
    currencySymbol?: string;
    size?: ControlSize;
    /** The value differs from the saved value. The box then has an accent border. */
    changed?: boolean;
    /** The value has a problem. The box then has a warn border. */
    invalid?: boolean;
    /** The gray text of an empty box. With no value, an empty box shows "0.00", or nothing with `allowBlank`. */
    placeholder?: string;
}

// The text editing commands of the browser, and the change that each one makes in a money input.
const _DELETE_BACKWARD = new Set([
    "deleteContentBackward",
    "deleteWordBackward",
    "deleteSoftLineBackward",
    "deleteHardLineBackward",
]);
const _DELETE_FORWARD = new Set([
    "deleteContentForward",
    "deleteWordForward",
    "deleteSoftLineForward",
    "deleteHardLineForward",
]);

/**
 * An input for an amount of money. The user types digits, and the last two digits are always the cents:
 * "123456" shows 1,234.56. `money.ts` holds the logic of each change.
 *
 * The first click or the Tab key selects the whole amount, so a new amount replaces it. A second click
 * puts the cursor where the user clicks.
 */
export default function MoneyInput({
    value,
    onChange,
    allowNegative = false,
    allowBlank = false,
    currencySymbol = "$",
    size = "form",
    changed = false,
    invalid,
    className,
    id,
    disabled,
    placeholder,
    onFocus,
    onBlur,
    onPointerDown,
    onClick,
    ...rest
}: MoneyInputProps) {
    const field = useFieldControl(id, invalid);
    const ref = useRef<HTMLInputElement>(null);
    const [draft, setDraft] = useState(() => draftFromValue(value));
    // The last value that the parent gave or that this input reported. A different value from the
    // parent, such as a revert, replaces the draft. The same value keeps the draft, so an empty box
    // stays different from a typed zero.
    const [known, setKnown] = useState(value);
    if (value !== known) {
        setKnown(value);
        setDraft(draftFromValue(value));
    }
    const text = formatDraft(draft);

    const pendingCaret = useRef<number | null>(null);
    useLayoutEffect(() => {
        const input = ref.current;
        const caret = pendingCaret.current;
        pendingCaret.current = null;
        if (input && caret !== null && document.activeElement === input) input.setSelectionRange(caret, caret);
    });

    const commit = (next: MoneyDraft, caret: number) => {
        setDraft(next);
        pendingCaret.current = caret;
        const nextValue = draftValue(next, allowBlank);
        if (nextValue !== known) {
            setKnown(nextValue);
            onChange(nextValue);
        }
    };

    // The component makes each change itself, so that only digits and a leading minus sign get in.
    const handleBeforeInput = useEffectEvent((e: InputEvent) => {
        const input = ref.current;
        if (!input) return;
        const start = input.selectionStart ?? text.length;
        const end = input.selectionEnd ?? start;

        if (e.inputType === "insertFromPaste" || e.inputType === "insertFromDrop") {
            e.preventDefault();
            const pasted = draftFromPaste(e.dataTransfer?.getData("text/plain") ?? e.data ?? "", allowNegative);
            if (pasted) commit(pasted, formatDraft(pasted).length);
            return;
        }

        let edit: MoneyEdit;
        if (e.inputType === "insertText" || e.inputType === "insertReplacementText") {
            edit = { kind: "insert", text: e.data ?? e.dataTransfer?.getData("text/plain") ?? "" };
        } else if (_DELETE_BACKWARD.has(e.inputType)) {
            edit = { kind: "deleteBackward" };
        } else if (_DELETE_FORWARD.has(e.inputType)) {
            edit = { kind: "deleteForward" };
        } else if (e.inputType === "historyUndo" || e.inputType === "historyRedo") {
            // The browser history does not know the changes of this component.
            e.preventDefault();
            return;
        } else {
            // A cut, and any other change, goes to `handleChange`.
            return;
        }
        e.preventDefault();
        const result = applyEdit(draft, start, end, edit, allowNegative);
        if (result) commit(result.draft, result.caret);
    });

    useEffect(() => {
        const input = ref.current;
        if (!input) return;
        const listener = (e: InputEvent) => handleBeforeInput(e);
        input.addEventListener("beforeinput", listener);
        return () => input.removeEventListener("beforeinput", listener);
    }, []);

    // Only a change that `handleBeforeInput` did not stop gets here. Read the whole text again.
    const handleChange = (raw: string, selectionEnd: number | null) => {
        const next = draftFromText(raw, allowNegative);
        if (!next) {
            setDraft({ ...draft });
            return;
        }
        const digitsRight = digitsAfter(raw, selectionEnd ?? raw.length);
        commit(next, caretForDigitsRight(formatDraft(next), digitsRight));
    };

    // A click that gives the focus selects the whole amount. The browser puts the cursor at the click
    // after the focus, so the selection must come at the click. A second click keeps the cursor.
    const focusFromPointer = useRef(false);

    return (
        <span
            className={cx(styles.box, styles[size], changed && styles.changed, className)}
            onClick={() => ref.current?.focus()}
        >
            {currencySymbol !== "" && (
                <span className={styles.symbol} aria-hidden="true">
                    {currencySymbol}
                </span>
            )}
            <input
                {...rest}
                {...field}
                ref={ref}
                type="text"
                // A phone has no digit keypad with a minus key. So an input that can be negative uses the
                // normal keyboard: the user taps "123" to see the digits and the minus key. The component
                // ignores each other character.
                inputMode={allowNegative ? "text" : "numeric"}
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="done"
                disabled={disabled}
                placeholder={placeholder ?? (allowBlank ? undefined : "0.00")}
                value={text}
                className={cx(typeStyles.num, styles.input)}
                onChange={(e) => handleChange(e.target.value, e.target.selectionEnd)}
                onPointerDown={(e) => {
                    if (document.activeElement !== e.currentTarget) focusFromPointer.current = true;
                    onPointerDown?.(e);
                }}
                onFocus={(e) => {
                    e.currentTarget.select();
                    onFocus?.(e);
                }}
                onClick={(e) => {
                    if (focusFromPointer.current) {
                        focusFromPointer.current = false;
                        e.currentTarget.select();
                    }
                    onClick?.(e);
                }}
                onBlur={(e) => {
                    focusFromPointer.current = false;
                    const finished = finishDraft(draft);
                    if (finished !== draft) commit(finished, 0);
                    onBlur?.(e);
                }}
            />
        </span>
    );
}
