import { Link } from "@tanstack/react-router";
import * as stylex from "@stylexjs/stylex";
import { tokens } from "@notekeeper/tokens/tokens.stylex";

import UserMenu from "./user-menu";
import type { AuthSession } from "@/lib/auth/types";

const styles = stylex.create({
  header: {
    position: "fixed",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 50,
    backgroundColor: "var(--background)",
    borderBottom: "1px solid var(--border)",
  },
  bar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    paddingInline: tokens.space4,
    paddingBlock: tokens.space2,
  },
  nav: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space4,
    fontSize: tokens.fontSizeTitle3,
  },
  brand: {
    fontWeight: tokens.fontWeightSemibold,
    color: "var(--foreground)",
    textDecoration: "none",
  },
  navLink: {
    color: "var(--muted-foreground)",
    textDecoration: "none",
    transition: "color 150ms",
    ":hover": { color: "var(--foreground)" },
  },
  actions: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
  },
});

interface HeaderProps {
  isAuthenticated: boolean;
  userName: AuthSession["user"]["name"];
  userEmail: AuthSession["user"]["email"];
}

export default function Header({ isAuthenticated, userName, userEmail }: HeaderProps) {
  return (
    <header {...stylex.props(styles.header)}>
      <div {...stylex.props(styles.bar)}>
        <nav {...stylex.props(styles.nav)}>
          <Link to="/" {...stylex.props(styles.brand)}>
            Fullstack (Server Fn)
          </Link>
          {isAuthenticated && (
            <Link to="/todos" {...stylex.props(styles.navLink)}>
              Dashboard
            </Link>
          )}
        </nav>
        <div {...stylex.props(styles.actions)}>
          <UserMenu userName={userName} userEmail={userEmail} isAuthenticated={isAuthenticated} />
        </div>
      </div>
    </header>
  );
}
