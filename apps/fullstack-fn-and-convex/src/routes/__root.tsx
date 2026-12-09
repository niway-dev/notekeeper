import { HeadContent, Outlet, Scripts, createRootRoute } from "@tanstack/react-router";

import * as stylex from "@stylexjs/stylex";
import { Toaster } from "@notekeeper/web-ui";

import appCss from "../index.css?url";
import { ConvexConnectionProvider } from "@/lib/convex-provider";
import { themeBootScript } from "@/lib/theme";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      {
        charSet: "utf-8",
      },
      {
        name: "viewport",
        content: "width=device-width, initial-scale=1",
      },
      {
        title: "Notekeeper",
      },
    ],
    links: [
      {
        rel: "stylesheet",
        href: appCss,
      },
    ],
  }),
  component: RootDocument,
});

const styles = stylex.create({
  shell: {
    minHeight: "100svh",
  },
  main: {
    minHeight: "100svh",
  },
});

// Critical inline styles to prevent flash of unstyled content
const criticalStyles = `
  html, body { margin: 0; padding: 0; }
  html.dark, html.dark body { background-color: #0b0b0d; color: #f4f4f6; }
  html:not(.dark), html:not(.dark) body { background-color: #ffffff; color: #111111; }
`;

function RootDocument() {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootScript }} />
        <style dangerouslySetInnerHTML={{ __html: criticalStyles }} />
        <HeadContent />
      </head>
      <body suppressHydrationWarning>
        <ConvexConnectionProvider>
          <div {...stylex.props(styles.shell)}>
            <main {...stylex.props(styles.main)}>
              <Outlet />
            </main>
          </div>
        </ConvexConnectionProvider>
        <Toaster richColors />
        <Scripts />
      </body>
    </html>
  );
}
