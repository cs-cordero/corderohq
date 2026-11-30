import { cx } from "./cx";
import Icon from "./Icon";
import styles from "./MoveButtons.module.css";
import press from "./press.module.css";

interface MoveButtonsProps {
    /** The name of the item, such as "Groceries". The button labels use it. */
    name: string;
    /** "group" buttons are larger and have an ink border. "row" buttons are for one item in a group. */
    size?: "group" | "row";
    onUp: () => void;
    onDown: () => void;
    upDisabled?: boolean;
    downDisabled?: boolean;
}

/** The up and down buttons that change the order of a list. */
export default function MoveButtons({
    name,
    size = "row",
    onUp,
    onDown,
    upDisabled = false,
    downDisabled = false,
}: MoveButtonsProps) {
    const noun = size === "group" ? "group " : "";
    const iconSize = size === "group" ? 14 : 10;
    return (
        <div className={styles.pair}>
            <button
                type="button"
                aria-label={`Move ${noun}${name} up`}
                title={`Move ${noun}up`}
                disabled={upDisabled}
                onClick={onUp}
                className={cx(press.surface, styles.button, styles[size])}
            >
                <Icon name="arrowUp" size={iconSize} />
            </button>
            <button
                type="button"
                aria-label={`Move ${noun}${name} down`}
                title={`Move ${noun}down`}
                disabled={downDisabled}
                onClick={onDown}
                className={cx(press.surface, styles.button, styles[size])}
            >
                <Icon name="arrowDown" size={iconSize} />
            </button>
        </div>
    );
}
