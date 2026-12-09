import { useState } from "react";
import { Moon, Settings, Sun } from "lucide-react";
import * as stylex from "@stylexjs/stylex";
import { tokens } from "@notekeeper/tokens/tokens.stylex";
import { Button } from "@notekeeper/web-ui";

import { useConnection } from "@/lib/convex-provider";
import { applyTheme, readTheme } from "@/lib/theme";

const styles = stylex.create({
  root: {
    position: "relative",
    flexShrink: 0,
  },
  panel: {
    position: "absolute",
    top: "calc(100% + 4px)",
    insetInlineEnd: 0,
    zIndex: 50,
    display: "flex",
    flexDirection: "column",
    gap: tokens.space2,
    width: "min(280px, calc(100vw - 24px))",
    padding: tokens.space3,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "var(--border)",
    borderRadius: tokens.radiusControl,
    backgroundColor: "var(--popover)",
    color: "var(--popover-foreground)",
    fontSize: tokens.fontSizeBodySm,
    boxShadow: "0 8px 24px rgba(0, 0, 0, 0.35)",
  },
  url: {
    margin: 0,
    overflowWrap: "anywhere",
    color: "var(--muted-foreground)",
    fontFamily: "var(--nk-mono)",
    fontSize: tokens.fontSizeCaption,
  },
});

/** Settings affordance: the connected workspace, theme switch and the Disconnect action. */
export function SettingsMenu() {
  const { connection, disconnect } = useConnection();
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useState(() =>
    typeof document === "undefined" ? "dark" : readTheme(),
  );
  if (!connection) return null;

  function toggleTheme() {
    const next = readTheme() === "dark" ? "light" : "dark";
    applyTheme(next);
    setTheme(next);
  }

  return (
    <div {...stylex.props(styles.root)}>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Settings"
        aria-expanded={open}
        onClick={() => {
          setTheme(readTheme());
          setOpen((value) => !value);
        }}
      >
        <Settings size={16} />
      </Button>
      {open && (
        <div {...stylex.props(styles.panel)} role="region" aria-label="Workspace settings">
          <p {...stylex.props(styles.url)}>{connection.convexUrl}</p>
          <Button variant="outline" size="sm" onClick={toggleTheme}>
            {theme === "dark" ? <Sun size={14} aria-hidden /> : <Moon size={14} aria-hidden />}
            {theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setOpen(false);
              disconnect();
            }}
          >
            Switch workspace / Disconnect
          </Button>
        </div>
      )}
    </div>
  );
}
