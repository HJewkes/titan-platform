# machine-pressure

**Tier 0.** No titan dependencies. Private: consumed from this workspace, not published to npm.

## The problem it solves

Deciding whether a machine can take more work needs load, memory pressure and free memory,
and each comes from a different place on macOS and Linux. This package makes that one read
and applies one stop rule to it, so two gates on the same host agree on what "busy" means.

## When to reach for it

Before starting heavy work: an agent spawn, a test run, a transcription. Use `readLoad5`
when only the load matters. For reporting a service's health use [`health`](/reference/health).

## Example

```ts
import { readMachine, stopReason } from "@titan-design/machine-pressure";

const stop = stopReason(readMachine(), { load5: 28, pressureLevel: 2, freeMemoryPct: 20 });
if (stop !== undefined) console.warn(`not starting: ${stop}`);
```

## What it deliberately does not do

It holds no thresholds and does not wait, queue or retry. The limits and what to do about a
breach are the caller's policy.

## Gotchas

- A reading the machine would not give is absent, and `stopReason` never stops on it.
- On Linux the PSI `some avg60` of memory maps onto darwin's scale: under 10 is 1, under 40 is 2, else 4.
- `load5` stops only past its limit, pressure at its level, and free memory under its floor.
- `readMachine` runs `sysctl` synchronously on macOS.

## Where it came from

Extracted from the factory's Shepherd spawn gate and machine-stop watch.
