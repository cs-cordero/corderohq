import { formatMoney, type MoneyFormat } from "../format";
import typeStyles from "@corderohq/shared/styles/type.module.css";
import { cx } from "@corderohq/shared/ui/cx";

interface MoneyProps extends MoneyFormat {
    /** The amount in millionths of a dollar. */
    value: number;
    className?: string;
}

/** An amount of money as a figure. Use it in place of a direct call of `formatMoney` in JSX. */
export default function Money({ value, cents, sign, className }: MoneyProps) {
    return <span className={cx(typeStyles.num, className)}>{formatMoney(value, { cents, sign })}</span>;
}
