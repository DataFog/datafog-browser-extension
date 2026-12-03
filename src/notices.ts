/** What datafog says when a part of it isn't working right now. */

/**
 * A part of datafog that isn't working right now: what's down, and what
 * still works.
 */
export interface Notice {
  /** What isn't working, short enough for the badge's tooltip. */
  title: string;
  /** What that means and what still works. */
  body: string;
}

/** While the model that finds names and addresses is down. */
export const MODEL_DOWN: Notice = {
  title: "Names and addresses aren't being checked",
  body: "The model that finds them is currently unavailable. Every other type is still being checked though. datafog will keep trying the model.",
};
