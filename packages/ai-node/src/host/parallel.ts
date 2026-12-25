/**
 * parallel.ts — bounded concurrency for one plan wave (docs/01 D7, S5-4).
 *
 * `runWithCap` runs task factories with at most `cap` in flight. It is the only concurrency
 * primitive the runner needs: a wave's `parallelSafe` agents become tasks, everything else stays
 * sequential. Results keep task order; a rejection propagates after every task settled (never
 * leaves a dangling promise), so the caller can mark skipped nodes on the way out.
 */

/**
 * Run `tasks` with at most `cap` in flight (cap < 1 is treated as 1).
 * @param tasks - zero-arg factories (so a task does not start before a slot is free).
 * @param cap - maximum concurrent tasks.
 * @returns results in task order.
 * @throws the first rejection, after all in-flight tasks have settled.
 */
export async function runWithCap<T>(tasks: readonly (() => Promise<T>)[], cap: number): Promise<T[]> {
  const limit = Math.max(1, Math.floor(cap));
  const results: T[] = new Array(tasks.length);
  let next = 0;
  let firstError: { error: unknown } | undefined;
  const worker = async (): Promise<void> => {
    while (next < tasks.length) {
      const index = next++;
      try {
        results[index] = await (tasks[index] as () => Promise<T>)();
      } catch (error) {
        firstError ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, () => worker()));
  if (firstError !== undefined) throw firstError.error;
  return results;
}
