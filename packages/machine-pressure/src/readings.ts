/** A reading the machine would not give is absent, and no limit is applied to it. */
export interface MachineReadings {
  load5: number;
  /** The one-minute load average, read as the cores busy now; with `cores` it gives the measured headroom. */
  load1?: number;
  /** The cores this process may use (`os.availableParallelism()`). */
  cores?: number;
  /** Darwin's memory pressure level (1 normal, 2 warn, 4 critical); on Linux the PSI reading mapped onto it. */
  pressureLevel?: number;
  freeMemoryPct?: number;
}
