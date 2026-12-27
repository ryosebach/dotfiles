import { useActionScope } from "@getpaseo/plugin/client";
import { useQuery, type DefaultError, type QueryKey, type UseQueryOptions, type UseQueryResult } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useState } from "react";
import { SCOPES } from "./actions";

/**
 * Whether the screen a component is on is the one the user sees; true for what is on no screen of
 * this plugin's, such as the row in the sidebar.
 *
 * Paseo keeps every screen the user opened, hidden under the next one, so that going back shows it
 * as it was left. Ten pull requests opened from the list are ten screens. Each would read GitHub
 * again on every return to the window, and the one in front would wait for its answers among them.
 */
export const InFront = createContext(true);

/** Whether the screens that were open when the plugin was loaded are built again. Paseo does that in one go. */
let rebuilt = false;

/** Whether the screen that calls this is in front. The screen hands it down as `InFront`. */
export function useIsInFront(): boolean {
  // Paseo gives a screen its scopes only while it is in front. No key is bound to this one. An open
  // dialog leaves them alone, though the SDK says it may not: then the reads wait until it closes.
  const active = useActionScope(SCOPES.screen) !== null;
  // The scope comes after Paseo has gone through every screen behind. One the user has just opened
  // counts as in front until then, so that its first read does not wait. One that is built again
  // with the plugin may be behind another, so it does.
  const [opening, setOpening] = useState(rebuilt);
  if (active && opening) setOpening(false);
  useEffect(() => {
    rebuilt = true;
  }, []);
  return active || opening;
}

/**
 * `useQuery` for what a screen shows, which rests while the screen is behind another: nothing is
 * read on a return to the window, at an interval or after a change. What was read stays, and what
 * is old by the time the screen is in front again is read then.
 */
export function useScreenQuery<TQueryFnData = unknown, TError = DefaultError, TData = TQueryFnData, TQueryKey extends QueryKey = QueryKey>(
  options: UseQueryOptions<TQueryFnData, TError, TData, TQueryKey>,
): UseQueryResult<TData, TError> {
  const inFront = useContext(InFront);
  return useQuery({ ...options, enabled: inFront ? options.enabled : false });
}
