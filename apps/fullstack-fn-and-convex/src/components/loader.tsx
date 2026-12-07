import { Loader2 } from "lucide-react";
import * as stylex from "@stylexjs/stylex";
import { tokens } from "@notekeeper/tokens/tokens.stylex";

const spin = stylex.keyframes({
  from: { transform: "rotate(0deg)" },
  to: { transform: "rotate(360deg)" },
});

const styles = stylex.create({
  container: {
    display: "flex",
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
    paddingTop: tokens.space7,
  },
  spinner: {
    animationName: spin,
    animationDuration: "1s",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
});

export default function Loader() {
  return (
    <div {...stylex.props(styles.container)}>
      <Loader2 {...stylex.props(styles.spinner)} />
    </div>
  );
}
