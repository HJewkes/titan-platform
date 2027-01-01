import type { ReactNode } from "react";
import { Link, TASK_STAGE_META, Typography } from "@titan-design/react-ui";
import type { TaskStage } from "../../server/task-stage.js";
import { refToRoute } from "../refs.js";
import { open } from "../router.js";

/** Stage groups in board order; a list of open tasks has no done group, but a done task's detail still shows its stage. */
export const STAGE_ORDER: readonly TaskStage[] = ["blocked", "ready", "in-progress", "review", "done"];

/** A stage the console does not know (newer server, untrusted input) shows its raw text. */
export function stageLabel(stage: string): string {
  const known: Partial<Record<string, { label: string }>> = TASK_STAGE_META;
  return known[stage]?.label ?? stage;
}

export function GuessedCaption(): ReactNode {
  return (
    <Typography variant="caption" color="secondary">
      Stage guessed: no stage signal on this task
    </Typography>
  );
}

/** react-ui 0.20.0's `Link` renders no anchor (TD-493), so an outside link opens its own window. */
function pressFor(refText: string): (() => void) | undefined {
  const target = refToRoute(refText);
  if (target?.kind === "route") return () => open(target.route);
  if (target?.kind === "github") return () => window.open(target.url, "_blank", "noopener");
  return undefined;
}

/** A ref as a link through `refToRoute`, plain text when it leads nowhere; `RefChip` (TD-497) replaces it. */
export function RefLink({ refText, label }: { refText: string; label?: string }): ReactNode {
  const onPress = pressFor(refText);
  const text = label ?? refText;
  if (!onPress) return <Typography variant="body1">{text}</Typography>;
  return (
    <Link color="primary" isExternal={refText.startsWith("pr:")} onPress={onPress}>
      {text}
    </Link>
  );
}
