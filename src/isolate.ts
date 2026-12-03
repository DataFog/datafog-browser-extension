/**
 * Keep one bad item from failing a whole batch. Items that are processed
 * together, such as the findings in one review, are added a group at a time;
 * a group that fails is split in half until each item that can't be added is
 * found. Nothing here knows why an item failed, so it works the same for
 * conflicts between findings and for errors no one has seen yet.
 */

/** What a batch came to once the items that broke it were set aside. */
export interface Isolated<T, R> {
  /** The result for every item that could be processed. */
  result: R;
  /** The items processed, in the order given. */
  accepted: T[];
  /** The items set aside, in the order given; none if everything worked. */
  failed: T[];
}

export interface IsolateOptions<R> {
  /**
   * Release a result that a later, larger attempt replaced, such as a Core
   * plan that has to be discarded.
   */
  discard?: (result: R) => void;
  /**
   * The most attempts to make before setting aside every item not yet added,
   * so a batch that keeps failing costs a bounded amount of work.
   */
  maxAttempts?: number;
}

/** Enough to isolate a few failing items among a few hundred. */
const MAX_ATTEMPTS = 64;

/**
 * Process items together, setting aside only the ones that make it fail.
 *
 * An item is set aside when it fails together with the items accepted before
 * it, so of two items that only fail together, the earlier one is kept.
 * Callers order items by which to keep first.
 *
 * @param items The items, in the order to try them.
 * @param attempt Processes a set of items together; throws if it can't.
 * @param options Clean-up and limits.
 * @returns The result for the accepted items, and the items set aside.
 * @throws The first error when even no items at all can be processed, since
 *   then the failure isn't caused by any item.
 */
export async function isolateFailures<T, R>(
  items: readonly T[],
  attempt: (items: T[]) => Promise<R>,
  options: IsolateOptions<R> = {},
): Promise<Isolated<T, R>> {
  const { discard, maxAttempts = MAX_ATTEMPTS } = options;
  let attempts = 0;
  let accepted: T[] = [];
  let result: { value: R } | undefined;
  const failed = new Set<T>();

  /**
   * Try the accepted items with more added, keeping the result if it works.
   *
   * @param more The items to add.
   * @returns Whether they were added.
   */
  const tryAdding = async (more: T[]): Promise<boolean> => {
    attempts++;
    const worked = await attempt([...accepted, ...more]).then(
      (value) => ({ value }),
      () => undefined,
    );
    if (!worked) return false;
    if (result) discard?.(result.value);
    result = worked;
    accepted = [...accepted, ...more];
    return true;
  };

  /**
   * Add a group of items, splitting it until each failing item is found.
   *
   * @param group The items.
   */
  const add = async (group: T[]): Promise<void> => {
    if (!group.length) return;
    // Out of attempts: set the rest aside rather than let them through
    if (attempts >= maxAttempts) {
      for (const item of group) failed.add(item);
      return;
    }
    if (await tryAdding(group)) return;
    if (group.length === 1) {
      failed.add(group[0]);
      return;
    }
    const half = Math.ceil(group.length / 2);
    await add(group.slice(0, half));
    await add(group.slice(half));
  };

  // The common case: everything works in one attempt
  try {
    attempts++;
    result = { value: await attempt([...items]) };
    return { result: result.value, accepted: [...items], failed: [] };
  } catch (error) {
    // Nothing at all works: no item is to blame, so report the failure
    try {
      attempts++;
      result = { value: await attempt([]) };
    } catch {
      throw error;
    }
  }
  await add([...items]);
  return {
    result: result.value,
    accepted,
    failed: items.filter((item) => failed.has(item)),
  };
}
