/** Joins the truthy class names, e.g. cn("a", false, "b") -> "a b". */
export function cn(...inputs: Array<string | false | null | undefined>): string {
  return inputs.filter(Boolean).join(" ");
}
