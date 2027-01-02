# @titan-design/service-supervisor

## 0.1.0

### Minor Changes

- bdf12cb: Add `@titan-design/service-supervisor` with `renderSystemdUserService` and `renderLaunchAgentPlist`. active-work now renders its unit and plist through it; the unit's `NODE_ENV` line is now quoted like the other `Environment=` lines.
- 73be070: `ServiceSpec` takes `launchdStartInterval`, the seconds between launchd's starts of a job that exits. The systemd renderer ignores it.

### Patch Changes

- 14360cc: `renderSystemdUserService` and `renderLaunchAgentPlist` now throw on an environment key that is not a valid variable name (`[A-Za-z_][A-Za-z0-9_]*`).
- Updated dependencies [e114f17]
- Updated dependencies [eb89eaf]
- Updated dependencies [7890835]
- Updated dependencies [240a2fd]
- Updated dependencies [c759bad]
- Updated dependencies [3d19ff3]
- Updated dependencies [d1aa2f5]
- Updated dependencies [15f0901]
- Updated dependencies [dcee235]
  - @titan-design/daemon@0.10.0
