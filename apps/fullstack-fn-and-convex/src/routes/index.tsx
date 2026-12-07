import { createFileRoute, Link } from "@tanstack/react-router";
import * as stylex from "@stylexjs/stylex";
import { Button, Card, CardContent } from "@notekeeper/web-ui";
import { tokens } from "@notekeeper/tokens/tokens.stylex";
import { CheckCircle2, ArrowRight, Layers, Shield, Smartphone } from "lucide-react";

export const Route = createFileRoute("/")({
  component: HomePage,
});

const styles = stylex.create({
  page: {
    minHeight: "100svh",
    backgroundImage: "linear-gradient(to bottom, var(--background), var(--muted))",
  },
  section: {
    marginInline: "auto",
    maxWidth: "1152px",
    paddingInline: tokens.space4,
    paddingBlock: tokens.space10,
  },
  hero: {
    marginInline: "auto",
    maxWidth: "896px",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: tokens.space6,
    textAlign: "center",
  },
  heroTitle: {
    margin: 0,
    fontSize: tokens.fontSizeDisplay,
    lineHeight: tokens.lineHeightDisplay,
    fontWeight: tokens.fontWeightSemibold,
    color: "var(--foreground)",
  },
  heroAccent: {
    display: "block",
    marginTop: tokens.space2,
    color: "var(--primary)",
  },
  lead: {
    margin: 0,
    maxWidth: "672px",
    fontSize: tokens.fontSizeTitle3,
    lineHeight: tokens.lineHeightTitle3,
    color: "var(--muted-foreground)",
  },
  ctas: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: tokens.space3,
  },
  ctaButton: {
    fontSize: tokens.fontSizeTitle3,
  },
  arrow: {
    marginLeft: tokens.space2,
  },
  sectionTitle: {
    margin: 0,
    marginBottom: tokens.space8,
    textAlign: "center",
    fontSize: tokens.fontSizeTitle1,
    lineHeight: tokens.lineHeightTitle1,
    fontWeight: tokens.fontWeightSemibold,
    color: "var(--foreground)",
  },
  grid: {
    display: "grid",
    gap: tokens.space6,
    gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
  },
  featureBody: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.space4,
    padding: tokens.space6,
  },
  iconBox: {
    display: "flex",
    width: "48px",
    height: "48px",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: tokens.radiusControl,
    backgroundColor: "var(--accent)",
    color: "var(--primary)",
  },
  featureTitle: {
    margin: 0,
    fontSize: tokens.fontSizeTitle2,
    fontWeight: tokens.fontWeightSemibold,
    color: "var(--foreground)",
  },
  muted: {
    margin: 0,
    color: "var(--muted-foreground)",
  },
  ctaCard: {
    marginInline: "auto",
    maxWidth: "768px",
  },
  ctaBody: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: tokens.space6,
    padding: tokens.space10,
    textAlign: "center",
  },
  footer: {
    marginInline: "auto",
    maxWidth: "1152px",
    paddingInline: tokens.space4,
    paddingBlock: tokens.space8,
    borderTop: "1px solid var(--border)",
    textAlign: "center",
    fontSize: tokens.fontSizeBodySm,
    color: "var(--muted-foreground)",
  },
});

function HomePage() {
  const context = Route.useRouteContext();
  const { isAuthenticated } = context;

  return (
    <div {...stylex.props(styles.page)}>
      {/* Hero Section */}
      <div {...stylex.props(styles.section)}>
        <div {...stylex.props(styles.hero)}>
          <h1 {...stylex.props(styles.heroTitle)}>
            Fullstack Server Functions
            <span {...stylex.props(styles.heroAccent)}>No External API</span>
          </h1>
          <p {...stylex.props(styles.lead)}>
            A fullstack app using only TanStack Start server functions for all CRUD operations. No
            Elysia, no Eden treaty — just createServerFn for everything.
          </p>
          <div {...stylex.props(styles.ctas)}>
            {isAuthenticated ? (
              <Link to="/todos">
                <Button size="lg" style={styles.ctaButton}>
                  Go to Dashboard <ArrowRight {...stylex.props(styles.arrow)} />
                </Button>
              </Link>
            ) : (
              <>
                <Link to="/auth/signup">
                  <Button size="lg" style={styles.ctaButton}>
                    Get Started <ArrowRight {...stylex.props(styles.arrow)} />
                  </Button>
                </Link>
                <Link to="/auth/login">
                  <Button size="lg" variant="outline" style={styles.ctaButton}>
                    Sign In
                  </Button>
                </Link>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Features Section */}
      <div {...stylex.props(styles.section)}>
        <h2 {...stylex.props(styles.sectionTitle)}>Everything You Need to Build Fast</h2>
        <div {...stylex.props(styles.grid)}>
          <Card>
            <CardContent style={styles.featureBody}>
              <div {...stylex.props(styles.iconBox)}>
                <Layers size={24} />
              </div>
              <h3 {...stylex.props(styles.featureTitle)}>Server Functions Only</h3>
              <p {...stylex.props(styles.muted)}>
                All CRUD operations go through createServerFn. No separate API server, no HTTP
                client setup needed.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardContent style={styles.featureBody}>
              <div {...stylex.props(styles.iconBox)}>
                <Shield size={24} />
              </div>
              <h3 {...stylex.props(styles.featureTitle)}>Authentication Ready</h3>
              <p {...stylex.props(styles.muted)}>
                Better Auth with email/password, session management, and auth guards pre-configured.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardContent style={styles.featureBody}>
              <div {...stylex.props(styles.iconBox)}>
                <Smartphone size={24} />
              </div>
              <h3 {...stylex.props(styles.featureTitle)}>Self-Contained</h3>
              <p {...stylex.props(styles.muted)}>
                Single deployable unit. No external server dependency. Everything runs inside
                TanStack Start on Cloudflare Workers.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardContent style={styles.featureBody}>
              <div {...stylex.props(styles.iconBox)}>
                <CheckCircle2 size={24} />
              </div>
              <h3 {...stylex.props(styles.featureTitle)}>Todo CRUD Example</h3>
              <p {...stylex.props(styles.muted)}>
                A complete Todo feature using server functions for create, read, update, and delete
                operations.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardContent style={styles.featureBody}>
              <div {...stylex.props(styles.iconBox)}>
                <Layers size={24} />
              </div>
              <h3 {...stylex.props(styles.featureTitle)}>Shared Packages</h3>
              <p {...stylex.props(styles.muted)}>
                Reuses domain, application, and infrastructure packages from the monorepo for
                consistent architecture.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardContent style={styles.featureBody}>
              <div {...stylex.props(styles.iconBox)}>
                <CheckCircle2 size={24} />
              </div>
              <h3 {...stylex.props(styles.featureTitle)}>Type Safety</h3>
              <p {...stylex.props(styles.muted)}>
                End-to-end type safety from server functions to React hooks with Zod validation at
                the boundary.
              </p>
            </CardContent>
          </Card>
        </div>
      </div>

      {/* CTA Section */}
      <div {...stylex.props(styles.section)}>
        <Card style={styles.ctaCard}>
          <CardContent style={styles.ctaBody}>
            <h2 {...stylex.props(styles.sectionTitle)}>
              {isAuthenticated ? "Your Dashboard Awaits" : "Ready to Build?"}
            </h2>
            <p {...stylex.props(styles.lead)}>
              {isAuthenticated
                ? "Head to the dashboard to manage your todos."
                : "Sign up and explore the Todo CRUD example to see server functions in action."}
            </p>
            <Link to={isAuthenticated ? "/todos" : "/auth/signup"}>
              <Button size="lg" style={styles.ctaButton}>
                {isAuthenticated ? "Go to Dashboard" : "Create Free Account"}{" "}
                <ArrowRight {...stylex.props(styles.arrow)} />
              </Button>
            </Link>
          </CardContent>
        </Card>
      </div>

      {/* Footer */}
      <footer {...stylex.props(styles.footer)}>
        Fullstack Server Functions — All CRUD via createServerFn
      </footer>
    </div>
  );
}
