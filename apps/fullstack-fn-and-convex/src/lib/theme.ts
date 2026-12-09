export type Theme = "dark" | "light";

const THEME_KEY = "notekeeper.theme";

/** Runs before first paint (inlined in the document head): dark unless the user chose light. */
export const themeBootScript = `try{if(localStorage.getItem("${THEME_KEY}")==="light")document.documentElement.classList.remove("dark")}catch(e){}`;

export function readTheme(): Theme {
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

export function applyTheme(theme: Theme): void {
  document.documentElement.classList.toggle("dark", theme === "dark");
  try {
    window.localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Storage blocked: the choice lasts until the tab closes.
  }
}
