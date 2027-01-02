import { describe, expect, it } from "vitest";

import { refusal } from "./agents.js";
import { DispatchTimeoutError } from "./dispatch.js";
import { ResumeError, buildResumeAgentArgs, resumeArgs } from "./resume.js";

describe("resumeArgs", () => {
  it("guards a resume message that begins with a dash", () => {
    expect(resumeArgs("sess-1", "-1 on that approach")).toEqual([
      "-p",
      "--",
      "-1 on that approach",
      "--resume",
      "sess-1",
    ]);
  });

  it("refuses an empty session id, which would resume some other conversation", () => {
    expect(() => resumeArgs("", "hi")).toThrow(ResumeError);
    expect(() => resumeArgs("sess-1", " ")).toThrow(ResumeError);
  });
});

describe("buildResumeAgentArgs", () => {
  it("leaves a caller that does not opt in with exactly the argv it had before launchedBy", () => {
    expect(buildResumeAgentArgs("agent-x", "CI is red")).toEqual(["agent", "resume", "agent-x", "--message", "CI is red"]);
  });

  it("records a Shepherd launch and its reason", () => {
    expect(buildResumeAgentArgs("agent-x", "CI is red", { launchedBy: "shepherd", launchReason: "fix round" })).toEqual([
      "agent", "resume", "agent-x", "--message", "CI is red", "--launched-by", "shepherd", "--launch-reason", "fix round",
    ]);
  });
});

describe("resume reply timeout", () => {
  it("maps an advised resume timeout on stderr to a timeout", () => {
    // agent-chat's timeoutAdvice text for a resume frame; `resumeAgent` rejects through this `refusal`.
    const stderr =
      "broker did not answer resume_result: the broker may still resume item-42. Before retrying, check agent_list prefix:item-42 for a live row.\n";

    expect(refusal("agent resume", { status: 1, stdout: "", stderr })).toBeInstanceOf(DispatchTimeoutError);
  });
});
