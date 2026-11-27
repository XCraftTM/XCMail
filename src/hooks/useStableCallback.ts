import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * Returns a function with a stable identity that always calls the latest `fn`.
 * Lets memoized children (e.g. list rows) receive handlers that read current state
 * without re-rendering every time the parent renders.
 */
export function useStableCallback<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn);
  useLayoutEffect(() => {
    ref.current = fn;
  });
  return useCallback((...args: A) => ref.current(...args), []);
}
