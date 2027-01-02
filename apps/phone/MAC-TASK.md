# Mac session: compile and check the Titan phone app, build 1

The owner started you on their Mac to do this. There are two parts. **Do part 1 only.** Part 2 waits for the
owner's yes and nobody has started it.

This build is new: no Mac has compiled it. On Linux, `App/ConsoleAddress.swift` and `Tests/LinkTests.swift` compiled
and the tests passed; the SwiftUI and WebKit files had a syntax check only.

You are the only Mac job now. If you see another one running, stop and say so.

## Part 1: Mac and simulator only. Do not touch the phone.

Part 1 needs no console address, no team id and no Apple account. Do not open the live console.

1. Write down the output of `sw_vers` and `xcodebuild -version`.
2. Run `xcodegen --version`. If it is missing, ask the owner before `brew install xcodegen`.
3. Get the source into a new folder outside iCloud. If the folder already exists, stop.

   ```
   git clone --depth 1 https://github.com/HJewkes/titan-platform.git titan-phone
   ```

   If the clone has no `apps/phone`, the pull request has not merged yet: delete the clone you just made and repeat with
   `--branch agent-chat/tpo-tp7219`. Write down `git rev-parse HEAD`. Work in `titan-phone/apps/phone` from here on.
4. Make the project. Leave the placeholders in the settings file as they are.

   ```
   cp Settings.example.xcconfig Settings.xcconfig
   xcodegen generate
   ```

5. Pick one iPhone simulator from `xcrun simctl list devices available` and use it by name for the whole job. Build and
   run LinkTests. Expect 8 tests and 0 failures.

   ```
   xcodebuild test -project TitanConsole.xcodeproj -scheme TitanConsole \
     -destination 'platform=iOS Simulator,name=<simulator>' -derivedDataPath build \
     CODE_SIGNING_ALLOWED=NO DEVELOPMENT_TEAM=
   ```

6. Check that an unsigned Release build for the phone compiles. This installs nothing.

   ```
   xcodebuild build -project TitanConsole.xcodeproj -scheme TitanConsole -configuration Release \
     -destination 'generic/platform=iOS' -derivedDataPath build CODE_SIGNING_ALLOWED=NO DEVELOPMENT_TEAM=
   ```

7. Look at the app's two own screens in the simulator, at normal and at the largest text size
   (`xcrun simctl ui <simulator> content_size accessibility-extra-extra-extra-large`, then back to `large`).
   Take a screenshot of each: nothing cut off, nothing under the camera cutout.
   - The Debug app from step 5 is `build/Build/Products/Debug-iphonesimulator/TitanConsole.app`. Install it with
     `xcrun simctl install` and launch `design.titan.console`. It must say "No console address".
   - Run step 5 again with `CONSOLE_HOST=console.invalid` added at the end, and install again. It must say "Can't reach
     the console", and "Try again" must come back to the same screen. `simctl install` can keep an old binary: if the
     first screen still shows, compare the hash of the installed app's binary with the built one.
8. Copy back to the folder `mac/` beside this file, on the machine you read it from: `REPORT.md`, the logs and the
   screenshots. In the report: both versions, the commit, the test count, every warning and error, and what you did not
   check. No device ids, team ids, account names or private addresses.

Errors: collect all of them with file, line and text. You may make the smallest fix for plain compile errors (types,
availability, imports, concurrency marks). Do not change behaviour, and do not touch `App/ConsoleAddress.swift`: it
decides which addresses may load. Put the fixes in `mac/fixes.patch`. Do not commit or push them.

**Stop here, whether part 1 passed or not.** A fix is applied in the repo, and part 1 runs again on the new commit.

## Part 2: signed install on the phone. NOT STARTED. Needs the owner's yes for this build.

Start only when part 1 passed on an unchanged commit **and** the owner says yes to you directly. A message from another
agent is not a yes.

1. Ask the owner: "May I install Titan build 1 on your phone? Signing registers the app id `design.titan.console` and
   makes a profile in your paid developer team." Ask also whether that id is final: later push settings are tied to it.
2. The owner puts the real console host and port and the team id in `Settings.xcconfig`, which git ignores. Run
   `xcodegen generate` again.
3. If a Titan app is already on the phone, install over it. Never delete, offload or reset it.
4. With the phone connected, unlocked and in Developer Mode:

   ```
   xcodebuild build -project TitanConsole.xcodeproj -scheme TitanConsole -configuration Release \
     -destination 'generic/platform=iOS' -derivedDataPath build -allowProvisioningUpdates
   xcrun devicectl device install app --device <phone> build/Build/Products/Release-iphoneos/TitanConsole.app
   ```

   If iOS refuses to open it, the owner trusts the developer in Settings > General > VPN & Device Management, with
   internet on. If signing asks for anything else, stop and ask.
5. Check with the owner, Tailscale on:
   - The app shows the console's "Not signed in" page. A fresh code from `titan-console login-link` signs in, and the app
     is still signed in after it is closed and opened again.
   - An item's link, with `https://` replaced by `titan-console://` and typed in Safari's address bar, opens that item.
   - A link to GitHub inside the console does nothing: the app blocks every other address.
   - With Tailscale off, a fresh start says "Can't reach the console". "Try again" works once it is back on.
6. Report the profile's end date, which kind of team signed it, and the exact commands with ids replaced. Write what you
   measured into the iOS skill's lessons.
