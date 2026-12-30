import { describe, expect, it } from "vitest";
import { classifyLiveSession } from "./classify-live-session.js";
import {
  CAPTURED,
  CAPTURED_NOW,
  finishedTurn,
  interrupted,
  MONITOR_EXPIRED_AT,
  MONITOR_EXPIRY,
  NOTIFICATIONS,
  STARTED_AT,
  TASK_RESULTS,
  toolResult,
  type CapturedSession,
} from "./live-session-fixture.js";

const NOTHING = { agents: 0, shells: 0, loops: 0 };

const classify = ({ pidFile, transcript }: CapturedSession) => classifyLiveSession(pidFile, { transcript, now: CAPTURED_NOW });

const backgroundAfter = (...lines: string[]) =>
  classify({ pidFile: CAPTURED.atRest.pidFile, transcript: [...lines, ...finishedTurn] }).background;

describe("classifyLiveSession on captured sessions", () => {
  it.each([
    ["during a turn", CAPTURED.duringTurn, "working", NOTHING],
    ["at a permission prompt", CAPTURED.permissionPrompt, "needs-you", NOTHING],
    ["at a question", CAPTURED.question, "needs-you", NOTHING],
    ["at rest with a background shell", CAPTURED.backgroundShell, "done", { ...NOTHING, shells: 1 }],
    ["headless at rest with a background shell", CAPTURED.headlessBackgroundShell, "done", { ...NOTHING, shells: 1 }],
    ["headless with a background agent", CAPTURED.headlessBackgroundAgent, "working", { ...NOTHING, agents: 1 }],
    ["after an API error", CAPTURED.apiError, "error", NOTHING],
    ["at rest after a finished turn", CAPTURED.atRest, "done", NOTHING],
    ["before its first turn", CAPTURED.beforeFirstTurn, "idle", NOTHING],
  ] as const)("%s", (_, captured, state, background) => {
    expect(classify(captured)).toEqual({ state, background });
  });
});

describe("classifyLiveSession state", () => {
  it.each(["compacting", "IDLE", "", null])("an unrecognised status reads unknown, never idle (%j)", (status) => {
    const session = { ...CAPTURED.atRest.pidFile, status };

    expect(classifyLiveSession(session).state).toBe("unknown");
    expect(classifyLiveSession(session, { transcript: finishedTurn }).state).toBe("unknown");
  });

  it.each(["something new", null])("waiting for something never captured reads unknown (%j)", (waitingFor) => {
    expect(classifyLiveSession({ ...CAPTURED.question.pidFile, waitingFor }).state).toBe("unknown");
  });

  it("a finished turn after an API error clears the error", () => {
    expect(classify({ ...CAPTURED.apiError, transcript: [...CAPTURED.apiError.transcript, ...finishedTurn] }).state).toBe("done");
  });

  it("a half-written last line is ignored", () => {
    expect(classify({ ...CAPTURED.atRest, transcript: [...finishedTurn, '{"type":"assistant","isApiErr'] }).state).toBe("done");
  });

  it("without a transcript a shell status still shows the shell", () => {
    expect(classifyLiveSession(CAPTURED.backgroundShell.pidFile)).toEqual({ state: "idle", background: { ...NOTHING, shells: 1 } });
  });
});

describe("classifyLiveSession turns that are not the current state", () => {
  const beforeStart = (lines: string[]) =>
    lines.map((raw) => raw.replace(/"timestamp":"[^"]*"/, `"timestamp":"${new Date(STARTED_AT - 1000).toISOString()}"`));
  const stateAfter = (...transcript: string[]) => classify({ pidFile: CAPTURED.atRest.pidFile, transcript }).state;

  it("a resumed session with no new turn reads idle", () => {
    expect(stateAfter(...beforeStart(finishedTurn))).toBe("idle");
  });

  it("a resumed session whose last turn was an old API error reads idle", () => {
    expect(stateAfter(...beforeStart(CAPTURED.apiError.transcript))).toBe("idle");
  });

  it.each(["", " for tool use"] as const)("Esc after a partial reply reads idle (interrupted%s)", (suffix) => {
    expect(stateAfter(...finishedTurn, interrupted(suffix))).toBe("idle");
  });

  it("Esc before any reply to the prompt after an API error reads idle", () => {
    expect(stateAfter(...CAPTURED.apiError.transcript, interrupted())).toBe("idle");
  });

  it("a turn finished after an interrupt reads done", () => {
    expect(stateAfter(interrupted(), ...finishedTurn)).toBe("done");
  });

  it("a tool result that quotes the interrupt text does not end the turn", () => {
    const quoted = toolResult({ stdout: "[Request interrupted by user]", stderr: "" });

    expect(stateAfter(...finishedTurn, quoted)).toBe("done");
  });
});

describe("classifyLiveSession background badge", () => {
  it.each(Object.entries(NOTIFICATIONS))("a task announced finished by a %s is no longer running", (_, notify) => {
    expect(backgroundAfter(toolResult(TASK_RESULTS.shell), toolResult(TASK_RESULTS.agent), notify("aagent001"))).toEqual({
      ...NOTHING,
      shells: 1,
    });
  });

  it("a monitor that only reported an event is still running", () => {
    const event = NOTIFICATIONS["queued message"]("bmonitor1").replace("<status>completed</status>", "<event>hi</event>");

    expect(backgroundAfter(toolResult(TASK_RESULTS.monitor), event).shells).toBe(1);
  });

  it("an expired monitor is no longer running, though its notice has no status", () => {
    const shellsAt = (now: number, ...lines: string[]) =>
      classifyLiveSession(CAPTURED.atRest.pidFile, { transcript: lines, now }).background.shells;
    const started = toolResult(TASK_RESULTS.monitor);

    expect(shellsAt(MONITOR_EXPIRED_AT - 1, started)).toBe(1);
    expect(shellsAt(MONITOR_EXPIRED_AT, started, MONITOR_EXPIRY)).toBe(0);
  });

  it("a persistent monitor has no deadline", () => {
    const transcript = [toolResult({ ...TASK_RESULTS.monitor, persistent: true })];

    expect(classifyLiveSession(CAPTURED.atRest.pidFile, { transcript, now: MONITOR_EXPIRED_AT }).background.shells).toBe(1);
  });

  it.each([
    ["shell", "bshell001"],
    ["agent", "aagent001"],
    ["monitor", "bmonitor1"],
  ] as const)("a %s announced finished leaves nothing running", (kind, id) => {
    expect(backgroundAfter(toolResult(TASK_RESULTS[kind]), NOTIFICATIONS["queued message"](id))).toEqual(NOTHING);
  });

  it("a stopped shell is no longer running", () => {
    expect(backgroundAfter(toolResult(TASK_RESULTS.shell), toolResult(TASK_RESULTS.taskStop))).toEqual(NOTHING);
  });

  it("a recurring job counts as a loop until it is deleted", () => {
    expect(backgroundAfter(toolResult(TASK_RESULTS.cronCreate)).loops).toBe(1);
    expect(backgroundAfter(toolResult(TASK_RESULTS.cronCreate), toolResult(TASK_RESULTS.cronDelete)).loops).toBe(0);
  });

  it("a one-shot job counts as a loop until it fires", () => {
    const transcript = [toolResult(TASK_RESULTS.cronCreateOneShot)];
    const loopsAt = (now: number) => classifyLiveSession(CAPTURED.atRest.pidFile, { transcript, now }).background.loops;

    expect(loopsAt(CAPTURED_NOW)).toBe(1);
    expect(loopsAt(TASK_RESULTS.cronCreateOneShot.nextFireAt)).toBe(0);
  });

  it("a deleted one-shot job is no longer pending", () => {
    const deleted = toolResult({ id: TASK_RESULTS.cronCreateOneShot.id });

    expect(backgroundAfter(toolResult(TASK_RESULTS.cronCreateOneShot), deleted).loops).toBe(0);
  });

  it("a wakeup counts as a loop until it fires or is stopped", () => {
    const transcript = [toolResult(TASK_RESULTS.wakeup)];
    const loopsAt = (now: number) => classifyLiveSession(CAPTURED.atRest.pidFile, { transcript, now }).background.loops;

    expect(loopsAt(CAPTURED_NOW)).toBe(1);
    expect(loopsAt(TASK_RESULTS.wakeup.scheduledFor)).toBe(0);
    expect(backgroundAfter(...transcript, toolResult(TASK_RESULTS.wakeupStop)).loops).toBe(0);
  });

  it("work started before a resume died with the old process", () => {
    const beforeResume = new Date(STARTED_AT - 1000).toISOString();

    expect(backgroundAfter(toolResult(TASK_RESULTS.shell, beforeResume))).toEqual(NOTHING);
  });
});
