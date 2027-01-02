# machine-pressure: use this when

You are about to start heavy work (an agent spawn, a test run, a transcription) and need to know whether this machine can take it: `readMachine` for load, memory pressure and free memory (macOS sysctl or Linux `/proc` and PSI), `readLoad5` for load alone, and `stopReason` against your own limits. For reporting a service's health over HTTP use `health`.
