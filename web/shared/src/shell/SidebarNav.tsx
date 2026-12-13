import { NavLink } from "react-router";
import { cx } from "../ui/cx";
import styles from "./AppShell.module.css";

export interface NavItem {
    label: string;
    to: string;
    /** True when only an exact path match makes the item active. */
    end?: boolean;
}

export interface NavSection {
    /** A section with a title indents its links. */
    title?: string;
    items: readonly NavItem[];
}

/** The links of the sidebar, in sections. Each app gives its own sections. */
export default function SidebarNav({ sections }: { sections: readonly NavSection[] }) {
    return (
        <div className={styles.navSections}>
            {sections.map((section, index) => (
                <div key={section.title ?? index} className={styles.navSection}>
                    {section.title && <div className={styles.navHead}>{section.title}</div>}
                    <div className={cx(styles.navItems, section.title && styles.navItemsTitled)}>
                        {section.items.map((item) => (
                            <NavLink
                                key={item.label}
                                to={item.to}
                                end={item.end}
                                className={({ isActive }) =>
                                    cx(styles.navLink, section.title && styles.navLinkTitled, isActive && styles.active)
                                }
                            >
                                {item.label}
                            </NavLink>
                        ))}
                    </div>
                </div>
            ))}
        </div>
    );
}
