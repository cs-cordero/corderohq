import typeStyles from "@corderohq/shared/styles/type.module.css";
import type { Person } from "../types";
import ChoiceTile from "@corderohq/shared/ui/ChoiceTile";
import { cx } from "@corderohq/shared/ui/cx";
import styles from "./OwnerTiles.module.css";

interface OwnerTilesProps {
    people: readonly Person[];
    /** The personIds of the owners. Two or more make a joint owner. */
    owners: readonly string[];
    onChange: (owners: string[]) => void;
    disabled?: boolean;
}

/** One check tile for each person of the household, under the legend "Owners". */
export default function OwnerTiles({ people, owners, onChange, disabled }: OwnerTilesProps) {
    return (
        <fieldset className={styles.fieldset}>
            <legend className={cx(typeStyles.label, styles.legend)}>Owners</legend>
            <div className={styles.tiles}>
                {people.map((person) => (
                    <ChoiceTile
                        key={person.personId}
                        type="checkbox"
                        checked={owners.includes(person.personId)}
                        disabled={disabled}
                        onChange={(checked) =>
                            onChange(
                                checked ? [...owners, person.personId] : owners.filter((id) => id !== person.personId),
                            )
                        }
                    >
                        {person.name}
                    </ChoiceTile>
                ))}
            </div>
        </fieldset>
    );
}
