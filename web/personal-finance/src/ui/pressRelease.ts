import press from "./press.module.css";

// The time that `data-released` stays on a button. It is a little longer than the transition in press.module.css.
const _RELEASE_MS = 350;

/**
 * Let each button move smoothly from its pressed size to its next size. The press itself has no
 * transition, so it shows immediately. CSS alone cannot tell a release from a hover, so this sets
 * `data-released` on the button for a short time after the press.
 */
export function installPressRelease(): void {
    let pressed: HTMLElement | null = null;

    document.addEventListener(
        "pointerdown",
        (e) => {
            pressed = e.target instanceof Element ? e.target.closest<HTMLElement>(`.${press.surface}`) : null;
        },
        true,
    );

    const release = () => {
        const button = pressed;
        pressed = null;
        if (!button) return;
        button.setAttribute("data-released", "");
        window.setTimeout(() => button.removeAttribute("data-released"), _RELEASE_MS);
    };
    document.addEventListener("pointerup", release, true);
    document.addEventListener("pointercancel", release, true);
}
