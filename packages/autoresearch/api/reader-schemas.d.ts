import { z } from 'zod';

declare const ArRunViewSchema: z.ZodObject<{
    runId: z.ZodString;
    status: z.ZodEnum<{
        cancelled: "cancelled";
        cancelling: "cancelling";
        completed: "completed";
        failed: "failed";
        paused: "paused";
        recovery_required: "recovery_required";
        running: "running";
    }>;
    startedAt: z.ZodString;
    completedAt: z.ZodNullable<z.ZodString>;
    error: z.ZodNullable<z.ZodString>;
    stopReason: z.ZodOptional<z.ZodString>;
    target: z.ZodObject<{
        name: z.ZodString;
        pin: z.ZodString;
        ratchetRef: z.ZodString;
        metric: z.ZodObject<{
            primary: z.ZodString;
            direction: z.ZodEnum<{
                max: "max";
                min: "min";
            }>;
            guards: z.ZodArray<z.ZodString>;
            zeroTolerance: z.ZodArray<z.ZodString>;
            allGate: z.ZodArray<z.ZodString>;
            noOp: z.ZodArray<z.ZodString>;
            noise: z.ZodObject<{
                bandSigmas: z.ZodNumber;
                lockAfterPairs: z.ZodNumber;
                minPairs: z.ZodNumber;
                defaultBandPp: z.ZodNumber;
            }, z.core.$strip>;
        }, z.core.$strip>;
        phases: z.ZodArray<z.ZodString>;
        repo: z.ZodOptional<z.ZodString>;
        ratchetPrefix: z.ZodOptional<z.ZodString>;
    }, z.core.$strip>;
    settings: z.ZodObject<{
        lanes: z.ZodNumber;
        rounds: z.ZodNumber;
        minPool: z.ZodNumber;
    }, z.core.$strip>;
    baseline: z.ZodObject<{
        runs: z.ZodArray<z.ZodObject<{
            case: z.ZodString;
            repeat: z.ZodString;
            metrics: z.ZodRecord<z.ZodString, z.ZodNumber>;
            gates: z.ZodRecord<z.ZodString, z.ZodBoolean>;
            violations: z.ZodRecord<z.ZodString, z.ZodNumber>;
            usd: z.ZodNumber;
            wallS: z.ZodOptional<z.ZodNumber>;
        }, z.core.$strip>>;
        b0: z.ZodNumber;
    }, z.core.$strip>;
    best: z.ZodObject<{
        head: z.ZodString;
        primary: z.ZodNumber;
    }, z.core.$strip>;
    rounds: z.ZodArray<z.ZodObject<{
        round: z.ZodNumber;
        queue: z.ZodArray<z.ZodObject<{
            id: z.ZodString;
            round: z.ZodNumber;
            cell: z.ZodString;
            class: z.ZodString;
            direction: z.ZodString;
            hypothesis: z.ZodString;
            priority: z.ZodNumber;
            bold: z.ZodBoolean;
            source: z.ZodEnum<{
                followup: "followup";
                owner: "owner";
                planner: "planner";
                requeue: "requeue";
            }>;
            lineage: z.ZodString;
            parent: z.ZodOptional<z.ZodString>;
            differsFrom: z.ZodOptional<z.ZodString>;
            expectedEffect: z.ZodObject<{
                metric: z.ZodString;
                direction: z.ZodEnum<{
                    down: "down";
                    up: "up";
                }>;
                microSignal: z.ZodString;
            }, z.core.$strip>;
            lineageDepth: z.ZodOptional<z.ZodNumber>;
        }, z.core.$strip>>;
        rejected: z.ZodArray<z.ZodObject<{
            code: z.ZodString;
        }, z.core.$strip>>;
        plannerRetried: z.ZodBoolean;
        planner: z.ZodOptional<z.ZodObject<{
            agent: z.ZodString;
            sessionId: z.ZodOptional<z.ZodString>;
            mode: z.ZodOptional<z.ZodEnum<{
                resume: "resume";
                spawn: "spawn";
            }>>;
            usage: z.ZodOptional<z.ZodObject<{
                usd: z.ZodNumber;
                cacheReadTokens: z.ZodOptional<z.ZodNumber>;
                cacheWrite5mTokens: z.ZodOptional<z.ZodNumber>;
                cacheWrite1hTokens: z.ZodOptional<z.ZodNumber>;
                retries: z.ZodNumber;
            }, z.core.$strip>>;
        }, z.core.$strip>>;
        exempt: z.ZodDefault<z.ZodObject<{
            bold: z.ZodOptional<z.ZodString>;
            followup: z.ZodOptional<z.ZodString>;
        }, z.core.$strip>>;
        analysis: z.ZodArray<z.ZodString>;
        selection: z.ZodObject<{
            picks: z.ZodArray<z.ZodString>;
            draws: z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                draw: z.ZodNumber;
            }, z.core.$strip>>;
            plannerTopK: z.ZodArray<z.ZodString>;
        }, z.core.$strip>;
        ladders: z.ZodArray<z.ZodObject<{
            idea: z.ZodObject<{
                id: z.ZodString;
                round: z.ZodNumber;
                cell: z.ZodString;
                class: z.ZodString;
                direction: z.ZodString;
                hypothesis: z.ZodString;
                priority: z.ZodNumber;
                bold: z.ZodBoolean;
                source: z.ZodEnum<{
                    followup: "followup";
                    owner: "owner";
                    planner: "planner";
                    requeue: "requeue";
                }>;
                lineage: z.ZodString;
                parent: z.ZodOptional<z.ZodString>;
                differsFrom: z.ZodOptional<z.ZodString>;
                expectedEffect: z.ZodObject<{
                    metric: z.ZodString;
                    direction: z.ZodEnum<{
                        down: "down";
                        up: "up";
                    }>;
                    microSignal: z.ZodString;
                }, z.core.$strip>;
                lineageDepth: z.ZodOptional<z.ZodNumber>;
            }, z.core.$strip>;
            implementer: z.ZodDefault<z.ZodNullable<z.ZodObject<{
                agent: z.ZodString;
                sessionId: z.ZodOptional<z.ZodString>;
                resumedFrom: z.ZodOptional<z.ZodString>;
                mode: z.ZodOptional<z.ZodEnum<{
                    resume: "resume";
                    spawn: "spawn";
                }>>;
                account: z.ZodOptional<z.ZodString>;
            }, z.core.$strip>>>;
            active: z.ZodNullable<z.ZodObject<{
                stepId: z.ZodString;
                firstStartedAt: z.ZodString;
                restarts: z.ZodNumber;
            }, z.core.$strip>>;
            completed: z.ZodArray<z.ZodObject<{
                stepId: z.ZodString;
                completedAt: z.ZodString;
            }, z.core.$strip>>;
            implementUsd: z.ZodNullable<z.ZodNumber>;
            l0: z.ZodNullable<z.ZodObject<{
                ok: z.ZodBoolean;
                code: z.ZodOptional<z.ZodString>;
                checks: z.ZodOptional<z.ZodArray<z.ZodObject<{
                    name: z.ZodString;
                    ok: z.ZodBoolean;
                    code: z.ZodOptional<z.ZodString>;
                    ms: z.ZodOptional<z.ZodNumber>;
                }, z.core.$strip>>>;
            }, z.core.$strip>>;
            micro: z.ZodNullable<z.ZodObject<{
                predictedDirectionMet: z.ZodBoolean;
            }, z.core.$strip>>;
            evals: z.ZodArray<z.ZodObject<{
                case: z.ZodString;
                repeat: z.ZodString;
                metrics: z.ZodRecord<z.ZodString, z.ZodNumber>;
                gates: z.ZodRecord<z.ZodString, z.ZodBoolean>;
                violations: z.ZodRecord<z.ZodString, z.ZodNumber>;
                usd: z.ZodNumber;
                wallS: z.ZodOptional<z.ZodNumber>;
            }, z.core.$strip>>;
            outcome: z.ZodNullable<z.ZodObject<{
                verdict: z.ZodEnum<{
                    kept: "kept";
                    rejected: "rejected";
                    stopped: "stopped";
                }>;
                reason: z.ZodString;
                rungReached: z.ZodEnum<{
                    L0: "L0";
                    L1: "L1";
                    L2: "L2";
                    L3: "L3";
                    none: "none";
                }>;
                delta: z.ZodOptional<z.ZodNumber>;
                sigma: z.ZodOptional<z.ZodNumber>;
                head: z.ZodOptional<z.ZodString>;
                branch: z.ZodOptional<z.ZodString>;
                lesson: z.ZodOptional<z.ZodString>;
                against: z.ZodOptional<z.ZodObject<{
                    sigma: z.ZodNumber;
                    pairs: z.ZodNumber;
                    locked: z.ZodOptional<z.ZodBoolean>;
                    case: z.ZodOptional<z.ZodString>;
                    head: z.ZodOptional<z.ZodString>;
                    bandWidth: z.ZodOptional<z.ZodNumber>;
                }, z.core.$strip>>;
                lane: z.ZodOptional<z.ZodNumber>;
                fork: z.ZodOptional<z.ZodEnum<{
                    exploit: "exploit";
                    explore: "explore";
                }>>;
                usage: z.ZodOptional<z.ZodObject<{
                    implementUsd: z.ZodNumber;
                    evalUsd: z.ZodNumber;
                    microUsd: z.ZodNumber;
                }, z.core.$strip>>;
                reeval: z.ZodOptional<z.ZodObject<{
                    vs: z.ZodString;
                    decision: z.ZodEnum<{
                        kept: "kept";
                        rejected: "rejected";
                        requeued: "requeued";
                    }>;
                    reason: z.ZodString;
                }, z.core.$strip>>;
            }, z.core.$strip>>;
        }, z.core.$strip>>;
        ratchet: z.ZodNullable<z.ZodObject<{
            from: z.ZodString;
            to: z.ZodString;
        }, z.core.$strip>>;
        moves: z.ZodDefault<z.ZodArray<z.ZodObject<{
            from: z.ZodString;
            to: z.ZodString;
            kind: z.ZodEnum<{
                ff: "ff";
                merge: "merge";
                sync: "sync";
            }>;
            ideaId: z.ZodOptional<z.ZodString>;
        }, z.core.$strip>>>;
        reevals: z.ZodDefault<z.ZodArray<z.ZodObject<{
            ideaId: z.ZodString;
            from: z.ZodString;
            vs: z.ZodString;
            merge: z.ZodNullable<z.ZodString>;
            conflict: z.ZodOptional<z.ZodArray<z.ZodString>>;
            l0: z.ZodOptional<z.ZodObject<{
                ok: z.ZodBoolean;
                code: z.ZodOptional<z.ZodString>;
                checks: z.ZodOptional<z.ZodArray<z.ZodObject<{
                    name: z.ZodString;
                    ok: z.ZodBoolean;
                    code: z.ZodOptional<z.ZodString>;
                    ms: z.ZodOptional<z.ZodNumber>;
                }, z.core.$strip>>>;
            }, z.core.$strip>>;
            runs: z.ZodArray<z.ZodObject<{
                case: z.ZodString;
                repeat: z.ZodString;
                metrics: z.ZodRecord<z.ZodString, z.ZodNumber>;
                gates: z.ZodRecord<z.ZodString, z.ZodBoolean>;
                violations: z.ZodRecord<z.ZodString, z.ZodNumber>;
                usd: z.ZodNumber;
                wallS: z.ZodOptional<z.ZodNumber>;
            }, z.core.$strip>>;
            delta: z.ZodOptional<z.ZodNumber>;
            decision: z.ZodEnum<{
                kept: "kept";
                rejected: "rejected";
                requeued: "requeued";
            }>;
            reason: z.ZodString;
        }, z.core.$strip>>>;
    }, z.core.$strip>>;
    registries: z.ZodObject<{
        deadEnds: z.ZodArray<z.ZodObject<{
            cell: z.ZodString;
            targets: z.ZodArray<z.ZodString>;
            rungFailed: z.ZodString;
            deltaOverSigma: z.ZodOptional<z.ZodNumber>;
            lesson: z.ZodOptional<z.ZodString>;
            ideaId: z.ZodOptional<z.ZodString>;
            round: z.ZodOptional<z.ZodNumber>;
        }, z.core.$strip>>;
        bugs: z.ZodArray<z.ZodObject<{
            symptom: z.ZodString;
            fix: z.ZodString;
            source: z.ZodEnum<{
                L0: "L0";
                planner: "planner";
            }>;
            ideaId: z.ZodOptional<z.ZodString>;
            round: z.ZodOptional<z.ZodNumber>;
        }, z.core.$strip>>;
    }, z.core.$strip>;
    cells: z.ZodArray<z.ZodObject<{
        cell: z.ZodString;
        trials: z.ZodNumber;
        meanAbsDeltaOverSigma: z.ZodNumber;
        keepRate: z.ZodNumber;
        flag: z.ZodOptional<z.ZodEnum<{
            demote: "demote";
            explore: "explore";
        }>>;
    }, z.core.$strip>>;
    validator: z.ZodOptional<z.ZodObject<{
        maxLooks: z.ZodNumber;
        looks: z.ZodArray<z.ZodObject<{
            look: z.ZodNumber;
            at: z.ZodString;
            sha: z.ZodString;
            aggregate: z.ZodObject<{
                metrics: z.ZodRecord<z.ZodString, z.ZodNumber>;
                gates: z.ZodRecord<z.ZodString, z.ZodNumber>;
            }, z.core.$strip>;
            provenance: z.ZodString;
        }, z.core.$strip>>;
    }, z.core.$strip>>;
    snapshots: z.ZodDefault<z.ZodArray<z.ZodObject<{
        k: z.ZodNumber;
        tag: z.ZodString;
        sha: z.ZodString;
        branch: z.ZodString;
        pr: z.ZodNumber;
        url: z.ZodOptional<z.ZodString>;
        trigger: z.ZodEnum<{
            kept: "kept";
            "phase-end": "phase-end";
            spend: "spend";
        }>;
        round: z.ZodUnion<readonly [z.ZodNumber, z.ZodLiteral<"end">]>;
        logSha: z.ZodString;
    }, z.core.$strip>>>;
    snapshotPending: z.ZodDefault<z.ZodNullable<z.ZodObject<{
        trigger: z.ZodEnum<{
            kept: "kept";
            "phase-end": "phase-end";
            spend: "spend";
        }>;
    }, z.core.$strip>>>;
    syncs: z.ZodDefault<z.ZodArray<z.ZodObject<{
        round: z.ZodUnion<readonly [z.ZodNumber, z.ZodLiteral<"end">]>;
        pr: z.ZodNumber;
        state: z.ZodEnum<{
            closed: "closed";
            merged: "merged";
            open: "open";
        }>;
        merged: z.ZodOptional<z.ZodObject<{
            from: z.ZodString;
            to: z.ZodString;
            main: z.ZodString;
        }, z.core.$strip>>;
        conflict: z.ZodOptional<z.ZodArray<z.ZodString>>;
        frozen: z.ZodOptional<z.ZodArray<z.ZodString>>;
        treeChanged: z.ZodOptional<z.ZodBoolean>;
        gate: z.ZodOptional<z.ZodObject<{
            answered: z.ZodBoolean;
            resolved: z.ZodOptional<z.ZodString>;
        }, z.core.$strip>>;
        runs: z.ZodOptional<z.ZodArray<z.ZodObject<{
            case: z.ZodString;
            repeat: z.ZodString;
            metrics: z.ZodRecord<z.ZodString, z.ZodNumber>;
            gates: z.ZodRecord<z.ZodString, z.ZodBoolean>;
            violations: z.ZodRecord<z.ZodString, z.ZodNumber>;
            usd: z.ZodNumber;
            wallS: z.ZodOptional<z.ZodNumber>;
        }, z.core.$strip>>>;
        failed: z.ZodOptional<z.ZodString>;
    }, z.core.$strip>>>;
}, z.core.$strip>;
/** One row of `autoresearch.runs`; `best` is null until the baseline has run, and `round` is 0 until the first round starts. */
declare const ArRunSummarySchema: z.ZodObject<{
    runId: z.ZodString;
    target: z.ZodString;
    phase: z.ZodString;
    round: z.ZodNumber;
    rounds: z.ZodNumber;
    status: z.ZodEnum<{
        cancelled: "cancelled";
        cancelling: "cancelling";
        completed: "completed";
        failed: "failed";
        paused: "paused";
        recovery_required: "recovery_required";
        running: "running";
    }>;
    startedAt: z.ZodString;
    completedAt: z.ZodNullable<z.ZodString>;
    best: z.ZodNullable<z.ZodObject<{
        head: z.ZodString;
        primary: z.ZodNumber;
    }, z.core.$strip>>;
    spend: z.ZodNumber;
    openSnapshot: z.ZodDefault<z.ZodNullable<z.ZodObject<{
        k: z.ZodNumber;
        pr: z.ZodNumber;
    }, z.core.$strip>>>;
}, z.core.$strip>;

export { ArRunSummarySchema, ArRunViewSchema };
