# native/installer: packaging configuration (Stage B, after the HTML milestone only)

Packaging is with Electron Forge.
- **macOS:** DMG + ZIP, Developer ID, hardened runtime, notarytool, staple.
- **Windows:** Squirrel.Windows (default) + WiX MSI, signed with Azure Artifact Signing or an EV certificate in a cloud HSM.

Entitlements, Info.plist keys (`NSMicrophoneUsageDescription`) and the
signing/notarization CI steps live here. See `docs/native/STAGE_B_PLAN.md` §8.
