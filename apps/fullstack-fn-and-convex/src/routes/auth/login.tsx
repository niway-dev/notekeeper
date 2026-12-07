import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import * as stylex from "@stylexjs/stylex";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@notekeeper/web-ui";
import { tokens } from "@notekeeper/tokens/tokens.stylex";

import SignInForm from "@/components/sign-in-form";

const styles = stylex.create({
  page: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    paddingInline: tokens.space4,
    paddingBlock: tokens.space10,
  },
  card: {
    width: "100%",
    maxWidth: "400px",
  },
  footer: {
    marginTop: tokens.space4,
    fontSize: tokens.fontSizeBodySm,
    color: "var(--muted-foreground)",
  },
  link: {
    color: "var(--primary)",
    textDecoration: "none",
    ":hover": { textDecoration: "underline" },
  },
});

function LoginPage() {
  return (
    <div {...stylex.props(styles.page)}>
      <Card style={styles.card}>
        <CardHeader>
          <CardTitle>Welcome back</CardTitle>
          <CardDescription>Sign in to manage your todos.</CardDescription>
        </CardHeader>
        <CardContent>
          <SignInForm />
        </CardContent>
      </Card>
      <p {...stylex.props(styles.footer)}>
        Need an account?{" "}
        <Link to="/auth/signup" {...stylex.props(styles.link)}>
          Sign Up
        </Link>
      </p>
    </div>
  );
}

export const Route = createFileRoute("/auth/login")({
  component: LoginPage,
  beforeLoad: async (ctx) => {
    const { isAuthenticated } = ctx.context;
    if (isAuthenticated) {
      throw redirect({ to: "/todos" });
    }
  },
});
