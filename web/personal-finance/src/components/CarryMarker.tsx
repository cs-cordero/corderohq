import Icon from "@corderohq/shared/ui/Icon";
import Toggletip from "@corderohq/shared/ui/Toggletip";
import styles from "./CarryMarker.module.css";

/** "pin" is an amount for this month only. "arrow" is a new amount from this month on. */
export type CarryMarkerKind = "pin" | "arrow";

const _TEXT: Record<CarryMarkerKind, string> = {
    pin: "This month only",
    arrow: "Changes here, carries forward",
};

/**
 * The small icon before an amount that tells how the amount applies. A click or a tap shows the text,
 * and the text is also the hover text.
 */
export default function CarryMarker({ kind }: { kind: CarryMarkerKind }) {
    const text = _TEXT[kind];
    return (
        <Toggletip label={text} tip={text} align="right" className={styles.marker}>
            <Icon name={kind === "pin" ? "pin" : "arrowFromBar"} size={13} />
        </Toggletip>
    );
}
