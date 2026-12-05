/** What closing a sheet does, given what's under it: pop it, then maybe open a route. */
export interface SheetExit {
  readonly pop: "dismiss" | "back" | "none";
  readonly navigate?: "/" | "/server";
}

/**
 * Closing a sheet returns to whatever is under it. A pairing link opened from a cold start puts
 * the sheet on an otherwise empty stack, so it opens the tabs instead. Going to the Server tab
 * always navigates, from wherever the sheet was opened.
 */
export function sheetExit(
  state: { readonly canDismiss: boolean; readonly canGoBack: boolean },
  to: "/" | "/server" = "/",
): SheetExit {
  const pop = state.canDismiss ? "dismiss" : state.canGoBack ? "back" : "none";
  if (to === "/server") return { pop, navigate: "/server" };
  return pop === "none" ? { pop, navigate: "/" } : { pop };
}
