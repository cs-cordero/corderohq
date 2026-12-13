import type { ReactNode } from "react";

// The line icons of the mockups. Each icon uses `currentColor`, so it takes the colour of its text.
interface IconShape {
    viewBox: number;
    strokeWidth: number;
    square?: boolean;
    body: ReactNode;
}

const ICONS = {
    pencil: {
        viewBox: 16,
        strokeWidth: 1.5,
        body: <path d="M10.5 2.5l3 3L6 13H3v-3z" />,
    },
    menu: { viewBox: 24, strokeWidth: 1.6, body: <path d="M3 6.5h18M3 12h18M3 17.5h18" /> },
    chevronLeft: { viewBox: 24, strokeWidth: 1.6, body: <path d="M15 5l-7 7 7 7" /> },
    chevronRight: { viewBox: 24, strokeWidth: 1.6, body: <path d="M9 5l7 7-7 7" /> },
    chevronDown: { viewBox: 16, strokeWidth: 1.5, body: <path d="M3.5 6l4.5 4.5 4.5-4.5" /> },
    back: { viewBox: 16, strokeWidth: 1.6, body: <path d="M10 3L5 8l5 5" /> },
    arrowUp: { viewBox: 16, strokeWidth: 1.6, body: <path d="M3.5 10l4.5-4.5 4.5 4.5" /> },
    arrowDown: { viewBox: 16, strokeWidth: 1.6, body: <path d="M3.5 6l4.5 4.5 4.5-4.5" /> },
    pin: {
        viewBox: 16,
        strokeWidth: 1.4,
        square: true,
        body: <path d="M5 2h6M6.5 2v4.5L4 9.5h8L9.5 6.5V2M8 9.5V15" />,
    },
    arrowFromBar: { viewBox: 16, strokeWidth: 1.4, square: true, body: <path d="M2.5 3v10M5.5 8h8M10.5 5l3 3-3 3" /> },
    lock: {
        viewBox: 16,
        strokeWidth: 1.3,
        body: (
            <>
                <rect x="3" y="7" width="10" height="7" />
                <path d="M5 7V5a3 3 0 0 1 6 0v2" />
            </>
        ),
    },
    check: { viewBox: 16, strokeWidth: 1.8, body: <path d="M3 8.5l3 3 7-7" /> },
    close: { viewBox: 16, strokeWidth: 1.5, body: <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" /> },
    plus: { viewBox: 16, strokeWidth: 1.6, body: <path d="M8 2v12M2 8h12" /> },
    revert: {
        viewBox: 16,
        strokeWidth: 1.5,
        square: true,
        body: <path d="M5.5 3L2.5 6l3 3M2.5 6h7a4 4 0 0 1 0 8H6" />,
    },
    upload: { viewBox: 24, strokeWidth: 1.5, square: true, body: <path d="M12 16V4M7 9l5-5 5 5M4 20h16" /> },
    flip: {
        viewBox: 16,
        strokeWidth: 1.5,
        square: true,
        body: <path d="M4 2v12M1.5 4.5L4 2l2.5 2.5M12 14V2M9.5 11.5L12 14l2.5-2.5" />,
    },
    warning: {
        viewBox: 16,
        strokeWidth: 1.6,
        body: (
            <>
                <path d="M8 2.5L14 13.5H2Z" />
                <path d="M8 7v3" />
            </>
        ),
    },
} satisfies Record<string, IconShape>;

export type IconName = keyof typeof ICONS;

export const ICON_NAMES = Object.keys(ICONS) as IconName[];

interface IconProps {
    name: IconName;
    /** The width and the height in px. */
    size?: number;
    className?: string;
}

/** A decorative icon. A screen reader skips it, so the control around it must have a text or a label. */
export default function Icon({ name, size = 16, className }: IconProps) {
    const icon: IconShape = ICONS[name];
    return (
        <svg
            width={size}
            height={size}
            viewBox={`0 0 ${icon.viewBox} ${icon.viewBox}`}
            fill="none"
            stroke="currentColor"
            strokeWidth={icon.strokeWidth}
            strokeLinecap={icon.square ? "square" : undefined}
            strokeLinejoin="miter"
            aria-hidden="true"
            focusable="false"
            className={className}
        >
            {icon.body}
        </svg>
    );
}
