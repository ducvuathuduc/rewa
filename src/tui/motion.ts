// Movement can be turned off for one process by the --no-animation flag. The
// flag parser records it here, so every part of the screen follows it.

let still = false;

/** Whether the command line asked for no movement. */
export const noAnimation = (): boolean => still;

/** Turns movement off, as `--no-animation` does. */
export const setNoAnimation = (off = true): void => {
  still = off;
};
