import type { StatusInstance } from '../../engine/src/index.ts';

/** True when any status on the list satisfies `predicate`. */
export function definesStatus(statuses: readonly StatusInstance[], predicate: (status: StatusInstance) => boolean): boolean {
  return statuses.some(predicate);
}
