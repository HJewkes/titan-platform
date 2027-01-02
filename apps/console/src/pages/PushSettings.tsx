import type { ReactNode } from "react";
import { Alert, EmptyState, Section, SectionContent, SectionHeader, Typography, VStack } from "@titan-design/react-ui";
import { Spinner } from "../shell/Loading.js";
import { useQuery, type ServedCommands } from "../data/rpc.js";

type PushStatus = ServedCommands["push.status"]["result"];
type ActiveStatus = Exclude<PushStatus, { mode: "off" }>;

const time = (at: number): string => new Date(at).toLocaleString();

/** The phone notification service's state. Read-only: the mode is set in the daemon's environment. */
export function PushSettings(): ReactNode {
  const status = useQuery("push.status");
  if (status.status === "loading") return <Spinner size="sm" label="Loading push status" />;
  if (status.data === undefined) return <Alert status="error" message={`Could not load push status: ${status.error.message}`} />;
  return (
    <Section testID="push-settings">
      <SectionHeader title="Phone notifications" subtitle="Set with TITAN_CONSOLE_PUSH, which applies at the console's next restart" />
      <SectionContent>{status.data.mode === "off" ? <Typography variant="body2">Push is off</Typography> : <ActivePush status={status.data} />}</SectionContent>
    </Section>
  );
}

function modeLine({ mode, hasSender, phones }: ActiveStatus): string {
  if (mode === "shadow") return "Push is in shadow: notices are logged and nothing is sent";
  if (!hasSender) return "Push is on, but this version cannot send yet, so nothing is sent";
  return phones === 0 ? "Push is on, but no phone is registered, so nothing is sent" : `Push is on for ${phones === 1 ? "1 phone" : `${phones} phones`}`;
}

/** Why notices have stopped, if they have: an unreadable source holds every push back, so the owner must be able to see it. */
function heldReason({ failed, gaps }: ActiveStatus): string | null {
  if (failed) return "The last check failed, so nothing was sent. The console's log has the reason.";
  if (gaps > 0) return `Held back: ${gaps === 1 ? "1 inbox source" : `${gaps} inbox sources`} could not be read`;
  return null;
}

function ActivePush({ status }: { status: ActiveStatus }): ReactNode {
  const held = heldReason(status);
  return (
    <VStack gap={2}>
      <Typography variant="body2">{modeLine(status)}</Typography>
      {held === null ? null : <Alert status="warning" message={held} />}
      <Typography variant="body2">{`${status.sentToday} of ${status.dailyLimit} immediate notices today`}</Typography>
      <Typography variant="caption" color="secondary">{status.sweptAt === null ? "Not checked yet" : `Last checked ${time(status.sweptAt)}`}</Typography>
      {status.recent.length === 0 ? <EmptyState title="No notice yet" /> : null}
      {status.recent.map((notice) => (
        <Typography key={notice.at} variant="caption" color="secondary" testID="push-notice">
          {`${time(notice.at)}, ${notice.lane === "now" ? "immediate" : "gathered"}, ${notice.items === 1 ? "1 item" : `${notice.items} items`}`}
        </Typography>
      ))}
    </VStack>
  );
}
