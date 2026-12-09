import { useState } from "react";
import type { FormEvent } from "react";
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import * as stylex from "@stylexjs/stylex";
import { tokens } from "@notekeeper/tokens/tokens.stylex";
import { Alert, AlertDescription, Button, Input, Label } from "@notekeeper/web-ui";

import { env } from "@/env/client";
import { saveConnection, validateConvexUrl } from "@/lib/connection-store";

const listThreads = makeFunctionReference<"query", { token: string }, unknown>("threads:list");

const styles = stylex.create({
  form: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.space4,
    width: "100%",
    maxWidth: "420px",
    marginInline: "auto",
    paddingInline: tokens.space4,
    paddingBlock: tokens.space6,
  },
  title: {
    margin: 0,
    fontSize: tokens.fontSizeTitle2,
    fontWeight: tokens.fontWeightSemibold,
    color: "var(--foreground)",
  },
  hint: {
    margin: 0,
    fontSize: tokens.fontSizeBodySm,
    color: "var(--muted-foreground)",
  },
  field: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.space2,
  },
});

/** One-shot `threads.list` call: proves the URL is a Notekeeper backend and the token is valid. */
async function pingBackend(convexUrl: string, token: string): Promise<string | null> {
  const client = new ConvexHttpClient(convexUrl);
  try {
    await client.query(listThreads, { token });
    return null;
  } catch (error) {
    const data = (error as { data?: unknown }).data;
    if (data === "unauthorized") return "The server rejected that token.";
    return "Could not reach a Notekeeper backend at that URL.";
  }
}

export function ConnectForm() {
  const [convexUrl, setConvexUrl] = useState(env.VITE_CONVEX_URL ?? "");
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError(null);
    const check = validateConvexUrl(convexUrl);
    if (!check.ok) return setError(check.reason);
    if (token.trim() === "") return setError("Enter your Notekeeper token.");
    setBusy(true);
    const failure = await pingBackend(check.url, token.trim());
    if (failure !== null) {
      setBusy(false);
      return setError(failure);
    }
    saveConnection({ convexUrl: check.url, token });
  }

  return (
    <form {...stylex.props(styles.form)} onSubmit={onSubmit} data-testid="connect-form">
      <h1 {...stylex.props(styles.title)}>Connect your Convex</h1>
      <p {...stylex.props(styles.hint)}>
        Notekeeper keeps your thread memory in your own Convex deployment. The URL and token stay in
        this browser.
      </p>
      <div {...stylex.props(styles.field)}>
        <Label htmlFor="convex-url">Convex URL</Label>
        <Input
          id="convex-url"
          type="url"
          inputMode="url"
          autoComplete="off"
          placeholder="https://your-slug.convex.cloud"
          value={convexUrl}
          onChange={(event) => setConvexUrl(event.target.value)}
        />
      </div>
      <div {...stylex.props(styles.field)}>
        <Label htmlFor="notekeeper-token">Notekeeper token</Label>
        <Input
          id="notekeeper-token"
          type="password"
          autoComplete="off"
          value={token}
          onChange={(event) => setToken(event.target.value)}
        />
      </div>
      {error !== null && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <Button type="submit" disabled={busy}>
        {busy ? "Connecting…" : "Connect"}
      </Button>
    </form>
  );
}
