# Changelog

## 0.2.328 — 2026-12-31

**Report Windows input outcomes and desktop access more accurately.**

- Report interactive desktop availability and integrity. Refuse input when a target requires higher integrity. Windows accepting events does not confirm the intended application change.
- Check pointer and keyboard delivery, including navigation keys. If an outcome is uncertain, inspect the target before taking another action.
- Improve Windows hardware reporting and preserve missing sensor readings as unavailable.
- Use a target-bound synthetic DOM edit for browser typing, verify the exact text result and never reinterpret an explicit browser target or uncertain browser outcome as native input. Unsupported fields and rich editors are refused; this is not trusted keyboard input or proof of application acceptance.
- Reject ambiguous or non-canonical Windows WebRTC input acknowledgements rather than reporting them as successful.

## 0.2.327 — 2026-12-31

- Align the runtime release version with the security-only client and hosted WebSocket dependency update. Native interop source and local runtime behavior are unchanged.

## 0.2.326 — 2026-12-30

- Skip delayed Windows process-tree termination after the original WebRTC launcher exits. Keep the existing admission block until its attached streams close.
- Stream closure alone cannot confirm that every descendant or native capture source has stopped.

## 0.2.325 — 2026-12-29

- Include hasMore in the initial terminal result. Report unread pages and output still draining after exit without advancing the cursor a second time.
- Keep missing numbered patch hunks classified as invalid input and separate the preview instructions from the example.

## 0.2.324 — 2026-12-28

- Add an optional exists_only mode to get_file_info. Return a boolean and the type for an existing path without reading its contents. Keep isolated file grants unchanged.
- Improve guidance for missing text files and patches without numbered hunks.

## 0.2.323 — 2026-12-28

- Keep the runtime paired with the 0.2.323 client. Active connection checks run in the agent, with no change to tool permissions or file formats.

## 0.2.322 — 2026-12-28

- Allow the Windows notification process to finish displaying a popup for the requested 1 to 60 seconds. Keep the existing five-second default and propagate launch errors without retrying.

## 0.2.321 — 2026-12-27

- Preserve verified file type and size when optional text metrics fail, including truncated UTF-16BE input. Calculate text metrics in one pass without allocating an array of all lines. File access checks and size limits are unchanged.
- Send one SHA-256 DTLS fingerprint in native video answers so strict viewers can verify the certificate when the WebRTC library also generates SHA-384 and SHA-512 entries. Keep the existing checks on received fingerprints.
- Support encrypted requests for direct video over host UDP candidates without asking for TURN credentials. Automatic routing remains the default. Signaling and input still use ReMCP.
- Improve macOS application inventory and handling of native file paths.

## 0.2.320 — 2026-12-22

- Version alignment with ReMCP 0.2.320: DTLS-SRTP fingerprint binding and strict SDP validation in browser adapters and native worker; signed Linux native Stop broker package/host integration tooling. No MCP tool catalog change.

## 0.2.319 — 2026-12-22

- Version alignment with ReMCP 0.2.319. Backend durable chat-thread PostgreSQL constraint fix and QA regression hardening; runtime native WebRTC DTLS compatibility is unchanged from 0.2.318. No MCP tool catalog change.

## 0.2.318 — 2026-12-22

- Version alignment with ReMCP 0.2.318. Native WebRTC worker DTLS handshake compatibility for OpenSSL 4 post-quantum ClientHello records; no MCP tool catalog change.

## 0.2.317 — 2026-12-22

- Version alignment with ReMCP 0.2.317. Native Windows confined-read hardening, durable write-receipt module, neutral cabinet theme and owner-trust delegation experiment are client/private changes; runtime source behavior is unchanged.

## 0.2.316 — 2026-12-22

- Version alignment with ReMCP 0.2.316. Owner-local files-write CLI and POSIX staging cleanup are in the client package; runtime source behavior is unchanged.

## 0.2.315 — 2026-12-22

- Share the 256 KiB isolated binary chunk limit and reject isolated `read_binary` offsets above the 8 MiB content limit or past EOF instead of clamping; align isolated read-only bounds with the client policy. No write tools are added to the runtime catalog.

## 0.2.314 — 2026-12-21

- Version alignment with ReMCP 0.2.314. macOS E2EE Keychain hardening, Linux installer PATH and console QR fixes are in the client package and installer entries; runtime source behavior is unchanged.

## 0.2.313 — 2026-12-21

- Seal browser WebRTC ICE/TURN configuration inside HPKE. `desktop_webrtc_status` advertises the agent-only `include_ice` capability solely to an owner-approved desktop peer; the paired device requests short-lived TURN credentials with its own bearer token, validates the fixed first-party ICE contract and merges the configuration into the sealed status reply.
- Encrypted desktop adapters consume sealed ICE when advertised, fail closed instead of downgrading to plaintext ICE allocation on sealed-path errors, and keep the existing HTTPS allocation path for older devices.

## 0.2.312 — 2026-12-20

- Add the opt-in Linux portal VAAPI H.264 encoder for the 1080p ultra profile, bounded capture preparation, and one-way software fallback on sustained encoding latency or hardware unavailability.
- Recheck active capture permission and discard stale prepared frames; verify capture cleanup before acknowledging Stop. Preserve source-only packaging, software defaults and existing security gates.
- Mark a late directory enumeration as incomplete when the traversal budget expires after native readdir settles, instead of reporting an empty directory.
- Local synthetic evidence is not proof of sustained 60 FPS display, real portal capture or WAN readiness.

## 0.2.310 — 2026-12-16

- Bound directory and bulk-file traversal, reuse admitted directory descriptors on Linux, and read unrestricted Windows file metadata without opening exclusively locked contents.
- Correct unified diff context and EOF markers, support standard Git new-file headers, preserve BOM/UTF-16 encodings, use linear line matching, and reject overlapping or ambiguous edits. Validate patch batches before writing; reject stale file snapshots before truncation.
- Retain exited process output until streams close, use unique search handles, and propagate cancellation through initial terminal waits and search polling.
- Bound CDP target validation and navigation readiness; no-wait navigation does not wait for a load event.
- Avoid redundant desktop display enumeration, preserve snapshot sub-capture failures, and share native Windows accessibility timeout budgets.
- Limit macOS accessibility queue and window-target cache size, mask PIN values, and batch JSON window discovery while retaining the original AX indices.

## 0.2.309 — 2026-12-15

- Version alignment with ReMCP 0.2.309. The Windows lazy files-provider binding and cabinet scope-label fixes are in the client package; runtime source behavior is unchanged.

## 0.2.308 — 2026-12-15

- Support the isolated read-only encrypted file worker on macOS alongside Linux, with canonical directory open/identity checks, real directory handles without `/proc` traversal, restricted system roots and the same five read-only file tools.
- Keep portable macOS runtime directory traversal working through canonical system aliases such as `/var -> /private/var` while refusing leaf symlinks and verifying directory inode identity.

## 0.2.307 — 2026-12-15

- Version alignment with ReMCP 0.2.307. The Windows encrypted authorization optimization is in the client package; the runtime source behavior is unchanged.

## 0.2.306 — 2026-12-14

- Stop native WebRTC capture and persist the confirmed Stop tombstone on graceful runtime shutdown before exit. Abrupt kill remains fail-closed.

## 0.2.305 — 2026-12-14

- Persist the exact native-confirmed WebRTC Stop session so an agent restart can answer a late Stop idempotently without reopening capture. A failed or unconfirmed Stop writes nothing and remains fail-closed.

## 0.2.304 — 2026-12-14

- Run the fixed per-user WinGet App Execution Alias without a stat gate so Windows application update checks return the CLI inventory instead of `provider_unavailable`.

## 0.2.303 — 2026-12-14

- Keep 720p and recover relayed desktop cadence: sustained loss and severe RTT spikes degrade quality, three clean reports recover it, and pixels are preserved until loss persists.
- Report an empty successful WinGet inventory as verified zero application updates on Windows.

## 0.2.302 — 2026-12-13

- Add read-only macOS Homebrew/Apple Software Update and Windows WinGet/Windows Update Agent checks, including Windows security classification and precise unavailable reasons. Advertise both software-check tools on Linux, macOS and Windows (95 runtime tools; 178-tool public review profile unchanged).
- Embed the real macOS pointer in native WebRTC capture and add the reviewed `REMCP_WEBRTC_MAC_CURSOR=0` rollback.
- Classify a locked Linux OS vault separately from a missing E2EE identity, wait with bounded backoff for unlock, and avoid the Mutter DisplayConfig unhandled rejection during GDM/session transitions.

## 0.2.301 — 2026-12-13

- Carry the reviewed WebRTC video-profile capability negotiation and fidelity/cadence updates used by the 0.2.301 remote screen release.
- Add complete read-only Linux software checks: installed-app paging, local APT update classification, cache counts, fwupd firmware status and Debian/Ubuntu security metadata. No refresh, download, install or deletion. Adds `inspect_update_availability` and `inspect_software_updates` (95 runtime tools; 178-tool public review profile unchanged).

## 0.2.300 — 2026-12-12

- No runtime source change; release metadata for the device-local desktop-control policy and E2EE media audit.

## 0.2.299 — 2026-12-12

- No runtime source change; release metadata for the hosted reasoning status-contract fix.

## 0.2.298 — 2026-12-12

- No runtime source change; release metadata for Stripe webhook retry and production-mode hardening.

## 0.2.297 — 2026-12-12

- No runtime source change; release metadata for the revoked-files-browser denial fix.

## 0.2.296 — 2026-12-12

- No runtime source change; release metadata for the encrypted-files enrollment validator fix.

## 0.2.295 — 2026-12-12

- No runtime source change; release metadata for the encrypted-files owner policy and browser scope automation.

## 0.2.294 — 2026-12-12

- No runtime source change; release metadata for hosted AI admission and chat resilience.

## 0.2.293 — 2026-12-12

- Add the explicit owner-local E2EE auto-approve policy for browser enrollment; AI assistant grants and revoked browsers remain separately protected.

## 0.2.292 — 2026-12-11

**Smoother remote desktop video and recovery after connection loss.**

- Add the Motion profile to the optional desktop media worker. It targets up to 60 fps at 720p with VP8 or 480p with H.264. Actual frame rate depends on capture speed, CPU and network conditions.
- Correct timer drift and skip missed frame deadlines. Keep adaptive quality, explicit local consent and session-bound input.

## 0.2.291 — 2026-12-07

**Owner-approved isolated Linux encrypted file browsing (read-only).**

- Add a dedicated bounded runtime with explicit local read-only approval and no fallback to the ordinary file transport.
- Verify device and runtime identity, absolute paths and encrypted file contents; reject replaced roots, revoked grants and stale sessions.
- Add typed directory entries and snapshot-bound 15-entry pages; scan at most 4096 entries and mark incomplete results.
- Refuse multiply linked files and enforce an 8 MiB content limit, bounded text listings and safe filenames in the isolated grant; preserve legacy confined runtime compatibility. Windows/macOS encrypted file providers and encrypted write operations are not included.

## 0.2.290 — 2026-12-07

**Bound dependency-free content search reads and report incomplete coverage.**

- Report the count of eligible files skipped by the 2 MiB fallback limit without hiding smaller-file matches or affecting file-name search.
- Read only the admitted file descriptor, with an explicit byte cap and one-byte overflow probe, including files that grow after admission.
- Preserve exact-limit and short-read files, cancellation, descriptor identity, and existing search policy.
- Stabilize the late-mutation deduplication regression fixture without changing production timeouts or mutation replay behavior.

## 0.2.289 — 2026-12-07

**Preserve complete search matches when context and pagination are requested.**

- Count actual content matches rather than context rows or separator lines toward maxResults and page offsets.
- Keep before/after context together with each match, including overlapping matches and file boundaries.
- Parse NUL-delimited ripgrep paths safely, retain descriptor-pinned paths, bound streamed lines and omit binary-only diagnostics.
- Add four regression tests covering caps, pagination, overlapping context, complex filenames, large files and binary diagnostics.

## 0.2.288 — 2026-12-07

**Consistent hidden and ignored-directory search filters.**

- Keep generated and dependency directories excluded even when positive filename globs are supplied.
- Keep hidden descendants excluded unless explicitly enabled, while allowing explicitly selected roots and ordinary files named build.
- Traverse from the opened root, preserve returned paths and avoid ambient ripgrep configuration or executable resolution from the searched directory.
- Match relative filename and content-filter globs consistently across both engines, including root-anchored and recursive paths.
- Add regression coverage for all combinations of hidden and ignored opt-ins and both search engines.

## 0.2.287 — 2026-12-07

**Stable direct-file search result paths on Linux.**

- Return the requested file path instead of an internal process file descriptor for direct ripgrep matches and context lines.
- Keep descriptor-pinned reads, existing file access checks and command policy unchanged.
- Honor filename filters for direct-file searches, intersect independent name and filePattern filters for directory searches, and match case-insensitive filename globs with or without ripgrep.
- Add regression coverage for regex, literal, context and filtered searches, including the dependency-free scanner.

## 0.2.286 — 2026-12-06

**Windows runtime diagnostics and native-helper initialization.**

- Initialize the WinForms native helper only for a matching native control; ordinary UI Automation writes no longer initialize an unused compiler.
- Treat a compiler or policy refusal as a terminal error for that operation, without retrying a blocked helper or falling back to unverified input actions.
- Keep antivirus protection enabled and require security review of missing runtime or failed handshake symptoms before an approved recovery. Source-only package integrity is not an antivirus verdict.
- The original Kaspersky Premium incident remains open pending affected-version verification and vendor follow-up.

## 0.2.285 — 2026-12-05

**Reduced redundant Linux screen-frame copying.**

- Reuse the already detached immutable RGB bytes when a GStreamer frame has exactly the expected packed length, avoiding a redundant full-frame copy.
- Preserve the existing padded-row and trailing-byte semantics, size bounds, OS-approved capture and video profile limits.
- Exercise packed and padded RGB cases and synthetic WebRTC decoding without recording the desktop. End-to-end FPS depends on codec, device and load.

## 0.2.284 — 2026-12-04

**Lossless terminal output delivery.**

- Bound pattern-wait previews by the configured live response limit before advancing the sequential cursor.
- Preserve unread output when input is accepted or the caller cancels an interaction; avoid replaying delivered partial prompts.
- Keep oversized escaped output available through subsequent sequential reads.
- Cover truncated wait results, successful and cancelled input, and Unicode backlog paging with regression tests.

## 0.2.283 — 2026-12-04

**Confined file-read root attestation.**

- Bind Linux file-read policy to the actual anchored directory descriptor and reject symlink or replaced roots.
- Preserve the existing tool catalog and file confinement; add regression coverage for owner-scoped encrypted reads.

## 0.2.282 — 2026-12-04

**Terminal output reliability and native discovery.**

- Bound escaped output pages before advancing cursors, retain late stdout and stderr until streams close, and honor negative-offset lengths.
- Recognize additional bounded POSIX read-only forms and literal stdin for a fixed native data consumer; retain device restrictions and conservative arbitrary-session policy.
- Decouple cached Windows desktop discovery refresh from browser capability polling; native actions still require fresh verification.
- Correct platform-specific app paths and extend cross-platform regression coverage.

## 0.2.281 — 2026-12-04

**Remote desktop input expiry receipts.**

- Return an exact sequence-bound discard receipt for continuous input expired before native dispatch.
- Preserve fail-closed behavior on unknown outcomes, discrete input expiry, permission loss, replay and Stop.
- Cover slow display discovery and distinguish pre-dispatch expiration from a native input handler failure.

## 0.2.280 — 2026-12-04

**Shell-aware command policy and read-only inspection reliability.**

- Correct literal text classification for supported read-only commands in Bash, Zsh, CMD and PowerShell.
- Preserve local blocked-command rules and conservative checks for unsupported interpreter code.
- Identify matching policy rules in refusal messages without recommending disabling protection.
- Add native shell execution and policy regression tests across Linux, macOS and Windows.

## 0.2.279 — 2026-12-02

**Scoped maintenance approvals and recoverable quarantine.**

- Add opt-in Linux maintenance scanning, recoverable quarantine, and separate restoration approvals.
- Require independent local and server opt-ins plus explicit confirmation for permanent quarantine deletion.
- Preserve the default runtime catalog, strict device ownership, replay protection, and verified action receipts.

## 0.2.278 — 2026-12-01

**Agent startup and reconnect recovery.**

- Keep update discovery independent of an unavailable owner vault without allowing a plaintext downgrade.
- Connect the admitted agent before waiting for the local runtime and bound runtime negotiation.
- Distinguish a running local service and HTTP health from verified remote connectivity.
- Synchronize the reviewed cross-spawn security resolution into the public package lock.

## 0.2.277 — 2026-11-30

**Clarify unverified Windows desktop sessions.**

- Distinguish an unavailable interactive desktop from an inconclusive session probe, keeping native screen and input operations blocked until verification succeeds.

## 0.2.276 — 2026-11-29

**Linux ScreenCast saved-consent recovery.**

- Reject non-regular saved ScreenCast grant files without blocking the native worker; preserve owner-only and no-symlink validation.

## 0.2.275 — 2026-11-26

**Remote control session isolation and native video admission.**

- Normalize SDR color metadata and reject incompatible native capture SDP before opening a screen stream.
- Improve frame pacing and bounded remote-video quality handling.

- Bind native input and heartbeat to the authenticated HPKE peer; reject hosted plaintext control and prevent stale Windows input acknowledgements.
- Preserve independent verified remote sessions in background tabs while retaining explicit Connect, device approval and exact Stop.

## 0.2.274 — 2026-11-26

**Persistent consent-bound Windows native input and adaptive remote video quality.**

- Use a consent-bound persistent Windows native pointer/keyboard worker and verify the active desktop before delivery.
- Acknowledge native mouse delivery and expire delayed paste after clipboard acknowledgement.
- Adapt frame rate and resolution to RTCP feedback without reconnect; bound frame/input backlogs.

## 0.2.273 — 2026-11-26

- Durable Redis AOF fsync receipt for WebRTC Open admission.
## 0.2.272 — 2026-11-26

**Harden Linux service updates, encrypted client enrollment and release verification.**

- Stage Linux systemd unit updates before promotion, retain verified original identity and restrictive permissions, and refuse concurrent creation or detected replacement.
- Require explicit local AI client code comparison and authenticated encrypted read-only proof before persisting a new device pin; retain recovery evidence on uncertain cancellation.
- Use the production Redis TLS and mounted password policy for read-only WebRTC lease census; preserve native Stop and rollout admission requirements.

## 0.2.271 — 2026-11-26

**Strengthen remote session lifecycle, native recording cleanup and encrypted authorization.**

- Keep abandoned WebRTC view, control and preview starts fenced until their native Stop is confirmed; clear stale previews and serialize clipboard write-and-paste.
- Bound Redis quota operations, pending leases and drain accounting; count active leases without counting persistent fencing metadata.
- Reserve encrypted response capacity before side effects, retain lifecycle headroom, and distinguish authorization changes from cosmetic peer labels; expose owner-local aggregate pressure only.
- Finalize GNOME recordings on the originating D-Bus sender, allow bounded recording finalization time, preserve X11 authorization, and stop native media source tracks on setup or proxy failures.
- Remove failed uncommitted media install candidates and reuse verified environments with unchanged locked dependencies; retain potentially active older environments.
- Cancel recording helpers on MCP abort, wait for exit before staging cleanup, and reject recordings that exceed the current remote call budget before capture. Preserve local recording support up to 120 seconds.
- Isolate POSIX recording process groups, bound inherited-output cleanup, and forward scheduled wf-recorder finalization signals without nesting process-group ownership.
- Reject media installation if pairing, runtime or media configuration changes before commit; remove only a definitely uncommitted new environment.
- Stage complete macOS client/runtime releases before atomically switching the stable CLI entry; preserve prior releases and owner configuration.
- Preserve pairing and future-schema preferences with atomic file replacement; serialize runtime starts and fence relay access invalidation.
- Verify effective Linux service identity, escape literal systemd paths, and purge only recognized installer-created CLI launchers and PATH blocks.
- Persist encrypted enrollment recovery before approval and fence first OAuth code consumption against disconnect.
- Reserve a durable Stripe Checkout attempt per account before contacting Stripe; reconcile uncertain or completed sessions instead of creating duplicate subscriptions.
- Fence credential invalidation to the observed relay lease and verified credential generation; preserve a replacement agent.
- On explicit macOS purge, require verified LaunchAgent removal and stable launcher removal; preserve retained releases for separate offline maintenance because manually started processes may still use them.
- Align the runtime Node.js compatibility floor at 22.13.0.
- Reserve independent bounded Stop capacity under encrypted upload and lifecycle pressure.

## 0.2.270 — 2026-11-25

**Protect release inputs, Linux service ownership and workspace recovery.**

- Exclude local runtime data and compiled addons from source-only exports; verify exported tracked bytes against Git objects.
- Refuse changes or restarts to unrecognized Linux systemd units; preserve explicitly recorded legacy service paths.
- Preserve authenticated workspace navigation, coordinate account refresh, and reconcile ambiguous Docker actions without automatic retries.
- Bound anonymous OAuth registration frequency and keep keyboard focus inside Docker confirmation dialogs.
- Recheck encrypted peer authorization before tool dispatch, retain active call fences and bound concurrent E2EE work.
- Keep pending WebRTC admission fenced and require fresh Stop proof after an unresolved Open settles.
- Require existing OAuth client registrations during access checks, preserve active grants during cleanup, and validate cache limits.

## 0.2.269 — 2026-11-25

- Preserve exact 64-bit NTFS file identity during frozen WebRTC QA executable verification and private TURN configuration reads, avoiding false rejection of valid files with large file IDs.
- Retain pinned descriptor, ACL, size, digest and metadata checks; reject rounded identities, file replacement and unexpected content changes.

## 0.2.268 — 2026-11-25

- Fence queued WebRTC input to the capture epoch admitted at submission; reject revoked or replacement sessions.
- Add bounded device network measurement rounds and session-scoped progress for compatible agents, retaining cancellation and transfer admission.
- Strengthen reconnect and network diagnostics regression tests.

## 0.2.267 — 2026-11-24

**Improve desktop capture quality and remove overlapping cursors in remote control.**

- Use one browser cursor in control sessions. Windows, Wayland and X11 omit the remote pointer when the control viewer can draw it. Earlier viewers and view-only sessions preserve their existing behavior.
- Limit the GStreamer capture queue to the newest frame and raise the sharp profile to 1920×1080 at up to 24 fps. Interactive auto mode uses the 720p, 30 fps profile.
- Preserve approved device access, encrypted desktop signaling and input, DTLS-SRTP video, and verified native Stop.
- Coalesce queued adjacent text input while preserving keyboard action order and native Stop.
- Recover failed agent updates without concurrent launchers, preserve blocked-payload markers, drain output before replacement, and verify installed client version before runtime handoff.

## 0.2.265 — 2026-11-22

- Preserve explicit owner authorization, native Stop proof and safe WebRTC session fencing while preparing the desktop control release candidate.
- Maintain source-only Windows native interop and reviewed C# SHA-256 inventory; no new DLL or unchecked binary is shipped.
- Keep sensitive desktop operations behind owner-consented control, not merely an advisory readOnlyHint tool annotation.

## 0.2.264 — 2026-11-18

- Preserve pairing-bound HPKE identity and reviewed native permissions while adding safe, automatically recoverable first-time enrollment and local cancellation of pending browser or AI-client approvals.
- Improve consented WebRTC remote desktop control, keyboard/mouse/clipboard handling, quality profiles and Stop/reconnect fencing. Media remains DTLS-SRTP, not independently verified application-layer E2EE.
- Carry forward source-only Windows C# helpers with unchanged verified SHA-256 and release-version-aligned metadata. No DLL or signed native capture binary is added.

## 0.2.263 — 2026-11-17

- Remain version-aligned with the macOS Keychain terminal initialization repair. Native runtime and desktop media implementations are unchanged.

## 0.2.262 — 2026-11-16

- Remain version-aligned with the Linux E2EE stdio vault repair, native X11 capture and owned WebRTC session lifecycle.

## 0.2.261 — 2026-11-16

- Keep status, heartbeat and Stop reachable for an owned active or stopping WebRTC session when fresh desktop discovery becomes unavailable. New capture and input retain their existing readiness and permission checks.

## 0.2.260 — 2026-11-16

- Add owner-local X11 capture with bounded BGRA frames, primary-monitor refresh and single-thread resource cleanup.
- Preserve OS authority checks, Wayland Portal isolation, encrypted session input and confirmed native Stop.

## 0.2.259 — 2026-11-16

- Add source-only optional native WebRTC media and a pinned vendor wheel lock for Windows, macOS and Linux, installed through the matching first-party client.
- Add native media status and session-bound input control with explicit consent, sequence replay rejection and proven native process Stop fencing.
- Accept validated short-lived TURN data only from the trusted paired agent over private stdio metadata; reject model-selected relay destinations and credentials.
- Preserve source-only Windows helper integrity and operating system capture/input permissions. No first-party DLL or unsigned media executable is added.

## 0.2.258 — 2026-11-15

- Keep `@remcp/runtime` exactly version-aligned with the candidate public client and its DLL-free source-release Windows manifests.
- Export seven existing `fast-check` property tests for browser SSRF, DNS bypasses, private destinations and CDP loopback as a `.test.js` file while preserving their seeds and execution in `npm test`.
- Carry future CodeQL workflow detection and SLSA GitHub release provenance requirements; these do not change MCP tool permissions or native helper payloads.
- Harden existing opt-in Windows WebRTC QA: descriptor-pinned executable hashing and fail-closed TURN credential source verification (owner/DACL twice, pathname identity after read, explicit EOF). No new capture, control or E2EE permissions.
- Maintain the v0.2.257 Linux unit ownership protection in the matching client. No additional native capture binary, E2EE implementation, or remote control permission is included.

## 0.2.257 — 2026-11-15

- Provide a version-matched first-party runtime for the Linux systemd client hardening release.
- Runtime tool behavior, Windows source-only helper bytes, optional native media workers and remote-control authorization are unchanged.

## 0.2.256 — 2026-11-15

- Publish an exact corresponding runtime package for the macOS LaunchAgent handoff recovery client.
- No changes to DLL-free Windows helper sources, media worker packaging, remote input permissions or E2EE.

## 0.2.255 — 2026-11-15

- Release the exact corresponding first-party runtime version for the macOS supervisor recovery client.
- No new native worker, remote-control permission, DLL, or end-to-end control encryption is included; preserve fail-closed capture and existing tool authorization.

## 0.2.254 — 2026-11-15

- Open Linux XDG `.desktop` files through pinned no-symlink directory/file descriptors to prevent parent and final-file replacement races.
- Reject malformed repeated-dot private browser hosts and reserved IPv4-compatible/mapped IPv6 destinations while preserving strict CDP loopback-only trust.
- Add seeded browser policy property-fuzzing tests as development dependencies; no native DLL is included in this source-only runtime.

## 0.2.252 — 2026-11-12

**Discover and safely target additional Windows application windows.**

- Add `app_catalog`, `app_task`, and `app_navigate` runtime capabilities for structured app control.
- Enumerate multiple top-level windows per process using Win32 EnumWindows instead of a single MainWindowHandle.
- Scope native actions to the verified HWND, owner PID, application, title and interactive session; reject stale or mismatched targets.
- Preserve guarded UI Automation ValuePattern writes and recheck expected value before mutation.
- Move the Win32 enumeration and foreground ownership checks into hash-verified native .NET helpers, without per-action compiler invocation.
- Add `app_execute` as a single guarded browser/native App Engine action: exact DOM labels, origin and old-value checks, local readback, dry-run and explicit commit without implicit submission.
- Persist each committed App Engine UUID in an owner-private, crash-conservative local journal before dispatch; a restart or uncertain result cannot automatically repeat an external mutation. No cross-service exactly-once guarantee or automatic journal pruning.
- Use a deterministic short owner-private Unix socket path for trusted macOS/Linux application APIs when the normal path exceeds operating-system limits.
- Keep protected Windows IPC as future work. Latency improvement is not yet established for full remote RPC.
- The updated DLLs are currently NotSigned; no Authenticode signature or Kaspersky certification is claimed.
## 0.2.251 — 2026-11-12

- Align native helper installation-store metadata with the verified 0.2.251 client/runtime pair.
- Retain the fixed precompiled helper bytes and all Windows integrity, UIA and process-ownership checks from 0.2.250.

## 0.2.250 — 2026-11-12

- Respect system PowerShell execution policy for inline runtime helper invocations on Windows.
- Preserve Unicode and noninteractive I/O; no new tools or capability permissions.
- Replace inline C# interop compilation with packaged .NET assemblies and verify their SHA-256 before advertising Windows tools.
- Load validated helpers from an immutable per-release store; reject missing or altered helpers without recompiling a replacement.
- Handle managed UIA builds without LegacyIAccessiblePattern; retain UIA/MSAA, monitor, input and CoreAudio operations.
- Authenticode signing is not present in these artifacts. Antivirus compatibility and vendor classification are not certified.

## 0.2.249 — 2026-11-11

- Publish the version-aligned runtime alongside the ReMCP client 0.2.249 single-lost-pong recovery fix.
- Runtime tool capabilities, schemas and permissions are unchanged from 0.2.248.

## 0.2.248 — 2026-11-10

- Publish the version-aligned runtime for the ReMCP client 0.2.248 Windows interrupted-installer and cross-OS lifecycle fix.
- Runtime capabilities, tool schemas and security permissions remain unchanged from 0.2.247.

## 0.2.247 — 2026-11-10

- Publish the version-aligned runtime for the ReMCP 0.2.247 automatic downgrade-prevention fix.
- Runtime capabilities, tool schemas and security permissions remain unchanged from 0.2.246.

## 0.2.246 — 2026-11-10

- Publish the version-aligned runtime for the ReMCP client 0.2.246 Windows staged-update and status fix.
- Runtime capabilities, tool schemas and security permissions remain unchanged from 0.2.245.

## 0.2.245 — 2026-11-10

- Publish the version-aligned runtime for the ReMCP client 0.2.245 install convergence fix.
- Runtime capabilities, tool schemas and security permissions remain unchanged from 0.2.244.

## 0.2.244 — 2026-11-10

- Publish the version-aligned runtime for the ReMCP client 0.2.244 install-recovery change.
- Runtime capabilities, tool schemas and security permissions remain unchanged from 0.2.243.

## 0.2.243 — 2026-11-09

- Publish the version-aligned runtime for the ReMCP client 0.2.243 five-minute update polling change.
- Runtime capabilities, tool schemas and security permissions remain unchanged from 0.2.242.

## 0.2.242 — 2026-11-09

- Publish the version-aligned runtime for the ReMCP client 0.2.242 supervised npm-prefix update fix.
- Runtime behavior and tool schemas remain unchanged from 0.2.241.

## 0.2.241 — 2026-11-09

- Avoid running unrelated native desktop PowerShell probes for explicit CDP-readiness-only snapshots.
- Redact child-process arguments on failures without stderr while retaining bounded exit diagnostics.
- Update browser tool-selection guidance to prefer an opt-in readiness probe and native accessibility fallback.
- Preserve existing CDP loopback protection, authorization checks and ordinary computer snapshot semantics.

## 0.2.237 — 2026-11-06

- Detect Windows Session 0 without enumerating users or modifying Windows login/security settings, and report native desktop_session unavailable when no interactive process desktop exists.
- Hide native Windows GUI, capture and recording tools from advertised capability lists in Session 0 while retaining terminal, filesystem, document and independently available CDP/browser tools.
- Fail closed before invoking native desktop actions, screenshots and recording, including mixed action preflights.
- Cache only capability discovery, never action authorization; emit one atomic tools/list_changed notification when browser availability changes.
- Gate an experimental Linux WebRTC Stop acknowledgement on confirmed exit of its directly owned Python media worker, with bounded SIGTERM/SIGKILL escalation and fail-closed local admission. Do not equate this with signed process-tree or macOS/Windows native Stop proof; the feature remains off by default.
- Preserve runtime protocol compatibility and the published 0.2.235/0.2.236 fixes. Locked-user and background service session transitions require further native validation.

## 0.2.236 — 2026-11-05

- Report CDP readiness only for eligible page targets and classify configured unavailable CDP connections with bounded diagnostics.
- Retain browser authorization, loopback restrictions, runtime tool contracts and opt-in WebRTC boundaries.
- Coordinate with client macOS CLI alias corrections, without rewriting the already published fleet-safe 0.2.235 runtime.

## 0.2.235 — 2026-11-05

- Publish the unchanged local runtime in lockstep with the fleet-aware 0.2.235 ReMCP agent update.
- No additional runtime tools, permissions or protocol privileges; the update scheduling changes are client/backend coordination only.

## 0.2.234 — 2026-11-05

- Publish the unchanged local runtime with the compatible 0.2.234 ReMCP agent update.
- The agent reconnect and memory-bound transport improvements add no new runtime tools, device permissions or protocol privileges.

## 0.2.194 — 2026-10-28

- Ship the unchanged 84-tool runtime alongside the compatible 0.2.194 ReMCP agent with terminal QR pairing.
- Preserve authorization and all runtime capabilities from 0.2.193; the QR changes only the client onboarding experience.

## 0.2.193 — 2026-10-28

- Publish the unchanged 84-tool runtime interface in lockstep with the device pairing and agent update: the CLI requires the coordinated 0.2.193 release.
- Preserve browser, terminal, filesystem and authorization semantics from 0.2.192; the pairing security change belongs to the agent/server, not to a new runtime tool.

## 0.2.192 — 2026-10-28

- Accelerate `browser_find` role/text candidate filtering without omitting ARIA fallback semantics.
- Reduce redundant `browser_wait` Chrome reads and coalesce focus/clear for `browser_action` native text input.
- Reject CDP event waits and pending writes promptly when the debugging WebSocket disconnects.
- Preserve browser authorization, origin/DNS/SSRF checks, secure input events, credential redaction and the 84-tool contract.

## 0.2.191 — 2026-10-28

- Correct the catastrophic-command heuristic for shell wrappers that consume option values, including sudo, nice, ionice, and env split-string.
- Add no-side-effect guardrail regression cases; no new MCP tool or expanded device permission.
- Make the short-process terminal assertion wait for the real exit event after buffered output without changing runtime I/O behavior.
- This matcher is not a shell sandbox and cannot protect computers running with unrestricted God Mode; deployment still requires OS least-privilege mitigation.

## 0.2.190 — 2026-10-27

- Publish the runtime alongside the compatible ReMCP agent; the device HTTPS network probe is agent-owned and does not add runtime MCP tools.
- Preserve the existing 84-tool runtime contract while verifying public package source and release parity.

## 0.2.186 — 2026-10-26

- Return from same-document CDP navigation promptly when Page.navigate provides no new loaderId instead of awaiting a full load event that never fires.
- Cancel and remove per-navigation CDP event waiters when aborted, completed or disconnected; retain the genuine-document navigation wait and existing browser safety policy.
- Add deterministic cancellation coverage and real isolated Chromium navigation regression tests.

## 0.2.185 — 2026-10-26

**Make read-only browser discovery more focused and patch application fail safely.**

- Coalesce simultaneous read-only CDP readiness checks for the same validated endpoint, request implementation and timeout without sharing URL-policy decisions or mutating browser state.
- Honor browser tab ID, title and URL filters before expensive validation, while preserving per-target DNS, socket and SSRF checks.
- Reject incomplete multi-hunk patch writes to one file and out-of-range zero-context insertion positions instead of silently modifying the wrong text.
- Keep existing runtime tool schemas and authorization boundaries; validate across isolated Chromium, deterministic regressions and the full runtime suite.

## 0.2.184 — 2026-10-26

- Return initial output from long-running terminal sessions with a 45 ms exit-status grace instead of 175 ms, while preserving final exit codes for fast commands, silent-process timeout bounds and tool output schemas.
- Add regression coverage for first-output latency, structured exit state, incremental output and command cancellation.

## 0.2.181 — 2026-10-25

- Add bounded read-only `browser_devtools` Form Map and selector-scoped computed Styles/box-model inspection with no user-entered values, raw CSS, URL content or page text in diagnostic reports.
- Add optional `expected_tag` and `expected_type` safeguards for `fill_form` and workflow form batches; reject duplicates and detached DOM controls to reduce stale-selector writes.
- Keep explicit per-tab target_id, loopback Chrome CDP, URL/DNS safety checks, authenticated tool permissions, and explicit submit boundaries. Add real Chromium QA scripts and regression tests.

## 0.2.180 — 2026-10-25

- Add redacted `browser_navigation_failed`, `browser_target_stale`, `browser_session_lost` and `browser_guard_failed` classifications for Chrome CDP failures, without disclosing error details, tab IDs or URLs.
- Fail `Page.navigate` when Chrome provides a nonempty errorText instead of returning false success; preserve explicit target, origin and security checks.
- Add focused regression coverage without changing the public 84-tool runtime interface.

## 0.2.179 — 2026-10-25

- Add one-element native CDP listener diagnostics without exposing script source, page text or untrusted raw event handler content.
- Maintain the same 84 runtime tool names and the existing browser origin and permission boundaries.

## 0.2.178 — 2026-10-25

- Add bounded DOMSnapshot geometry diagnostics to detect potential viewport overflows and layout issues without screenshots.
- Preserve privacy of raw DOM content and do not misclassify suspected geometry issues as confirmed CSS defects.

## 0.2.177 — 2026-10-24

- Add native read-only Chrome DevTools diagnostics for console, network, performance, layout and accessibility, plus selected-tab DOM inspection in the web Devices workspace.
- Do not auto-start a user browser during read-only probes or expose CDP outside loopback.

## 0.2.176 — 2026-10-23

- Reduce screenshot CDP round-trips by batching viewport resolution with capture and reusing measured element dimensions.
- Cache Accessibility enablement per WebSocket connection with single-flight behavior.
- Filter malformed, mismatched or unsafe page WebSocket targets during discovery rather than exposing unusable tabs.
- Keep browser URL/DNS validation, permissions and the existing 83 operation definitions unchanged.

## 0.2.175 — 2026-10-22

- Carry forward the public 0.2.174 browser-policy and diagnostics-recording module extraction without weakening CDP or recording controls.
- Require the patched MCP client 2.3.1 development dependency and retain 83 runtime operation contracts.
- No new remote execution permissions or OAuth bypasses are introduced.

## 0.2.173 — 2026-10-22

- Return initial terminal output promptly after a bounded 175 ms grace when a long-running process writes without exiting.
- Preserve exit-status reporting for immediately completing commands, timeout upper bounds and process-session read/termination semantics.
- Add terminal regression tests; retain 83 runtime operation routes and unchanged authorization and device safety controls.


## 0.2.172 — 2026-10-22

- Add bounded host-wide CPU utilization sampling based on deltas from `os.cpus().times` so the dashboard can display real CPU percentages instead of treating load average as CPU%.
- Add `cpu.frequencyMHz` from reported per-core clock rates, with `null` for unsupported or invalid measurements.
- Preserve the existing `get_system_info` schema, 83-tool catalog, authentication restrictions, and backwards compatibility.


## 0.2.171 — 2026-10-21

- Require MCP Server SDK 2.3.0 or later; update the published dependency lock to the patched 2.3.x line.
- Preserve the existing local tool surface (83 tools), OS-specific safeguards, pairing and browser-origin restrictions. No additional permissions are introduced.

## 0.2.170 — 2026-10-20

- Reapply per-target CDP viewport emulation when opening a new guarded browser session; bound state to 64 targets and expire after 10 minutes.
- Fix inaccurate mobile browser QA readback after separate `set_viewport` and DOM/snapshot calls without widening browser-origin permissions.
- Add viewport persistence, target-isolation and expiry tests.

## 0.2.169 — 2026-10-19

- Emit redacted, bounded lifecycle events when ReMCP-owned Chrome exits and distinguish clean exit, nonzero exit, OS signal and spawn error.
- On a missing default loopback CDP endpoint, include a fresh, explicitly non-causal hint only if the managed browser process recently exited. Never auto-launch browser_tabs/browser_snapshot, and never reveal URLs, tab content, Chrome arguments, credentials or profile paths.
- Add detached subprocess, privacy, TTL and missing-listener regression tests.

## 0.2.165 — 2026-10-18

**Crash-session recovery without losing browser automation when the local snapshot budget fills.**

- When the dedicated Chromium profile already has 12 interrupted-session backups, preserve its tabs and all evidence and start a single, owner-only isolated browser profile instead of failing to launch.
- Reuse the isolated profile across subsequent starts; never copy credentials or account state. Emit a local warning that sign-in state is not shared.
- Still fail closed on unsafe symlinks, oversized evidence, unowned recovery directories or exhausted isolated-profile recovery capacity. No automatic deletion of backups.
- Keep 83 runtime operations, the ten hosted MCP definitions, URL/DNS/SSRF checks and authorization boundaries unchanged. Add regression tests for full-capacity and unsafe-profile cases.

## 0.2.154 — 2026-10-17

**ReMCP Gray v2 brand parity release.** The runtime tool contract remains at 83 operations with unchanged permissions and I/O semantics. The coordinated public client and OpenAI submission assets receive the owner-provided gray identity.


## 0.2.153 — 2026-10-17

- Split document, diagnostics, Wayland portal input and libei sender into bounded modules with compatible exports.
- Preserve the 83-tool catalog, protocol schemas and default-deny permissions.
- Partition oversized runtime test modules and add ephemeral workspace cleanup regression tests.
- Include all newly imported modules in the published runtime package.

## 0.2.151 — 2026-10-16

- Modularize core and extended MCP catalogs, retaining all 83 operation schemas and handlers.
- Extract Windows MSAA and macOS window-target code to small shared modules.
- Preserve user-visible output and maintain existing desktop/browser security checks.
- Refactor-only patch: no new MCP tool, access policy, or behavior change.


## 0.2.150 — 2026-10-15

- Read-only browser tab discovery and semantic snapshots no longer auto-launch a separate Chromium browser when CDP is unavailable.
- Give a clear Accessibility fallback (`ui_snapshot` / `ui_find`) without changing existing typed `structuredContent` for empty and non-empty lists.
- Keep explicit navigation as the sole browser auto-launch entry point, with existing CDP loopback and target safety controls.
- Add five regression tests. No new MCP tools or schemas; the 83-operation runtime catalog is preserved.


## 0.2.149 — 2026-10-14

- Automatically snapshot raw, local-only Chromium session files on crashed ReMCP CDP profiles before browser auto-launch; preserve orphaned tabs and prior snapshots without leaking URLs.
- Fail closed if session evidence cannot be backed up safely, and cap file sizes, total data and snapshot count.
- Add seven unit tests and document restoration limitations. No new runtime operations or MCP schema changes.

## 0.2.148 — 2026-10-14

- Request Chromium-native `--restore-last-session` only when the dedicated ReMCP browser profile has a crashed exit marker and persisted tab session files.
- Preserve intentional clean browser shutdown and first-run behavior; avoid following symlinked session directories or files.
- Use atomic file-descriptor validation for local session metadata to avoid check-then-open file races (CodeQL TOCTOU).
- Add cross-platform regression coverage for interrupted, clean, missing, malformed, new, and symlinked browser session profiles.
- No new tools or MCP schema changes.

## 0.2.147 — 2026-10-14

- Accelerated Chrome CDP tab discovery by validating existing page URLs with eight concurrent, bounded DNS/safety workers instead of sequential lookups.
- Limited enumeration to 1,000 candidate pages and 500 returned tabs while retaining ordering and the existing private-network/unsafe-scheme safety policy.
- Added regression coverage for concurrent discovery, ordered output, bounded work, and blocked pages; tool schemas and the 83-operation MCP surface remain unchanged.

## 0.2.146 — 2026-10-04

- No local runtime tool behavior or schema changes. This patch keeps `@remcp/runtime` aligned with the ReMCP 0.2.146 OpenAI submission-metadata release.
- The 83-operation runtime surface and MCP annotations remain unchanged; the release only synchronizes reviewer-facing metadata required by the OpenAI Apps submission form.

## 0.2.145 — 2026-10-04

- No local runtime tool behavior or schema changes. This patch keeps @remcp/runtime aligned with the ReMCP 0.2.145 Plugin Directory metadata release.
- The 83-operation runtime surface and MCP annotations remain unchanged; the release affects OpenAI package review/publication metadata only.

## 0.2.144 — 2026-10-03

- Linux ui_action focus is idempotent for controls that AT-SPI already reports as focused, avoiding GTK4/GLib focus errors from an unnecessary grabFocus() call.
- A failed/throwing grabFocus() is accepted only when an immediate AT-SPI state re-read proves the target became focused; otherwise the operation remains fail-closed.
- Live GNOME Text Editor verification reproduced the 0.2.143 failure and confirmed the patched handler succeeds on the same semantic text node. Tool names and schemas remain unchanged at 83 operations.

## 0.2.143 — 2026-10-03

- No local runtime tool behavior or schema changes. This patch keeps the runtime package version aligned with the ReMCP 0.2.143 hosted/plugin release.
- The 83-operation runtime surface remains unchanged; the release only makes the four OpenAI-published skills describe the compact hosted façade routing explicitly.

## 0.2.142 — 2026-10-03

- No local runtime tool behavior or schema changes. This patch keeps the runtime package version aligned with the ReMCP 0.2.142 hosted/plugin release.
- The 83-operation runtime surface remains unchanged; the OpenAI-specific change only narrows the published skill catalog.

## 0.2.141 — 2026-10-02

- Linux `display_inventory` capability discovery now uses the same real backend resolver as execution instead of treating every Wayland session as supported.
- wlroots compositors gain a native `wlr-randr` parser for connector metadata, logical position/size, scale, transform, pixel mode and refresh rate; the fallback chain is Mutter → wlr-randr → xrandr.
- Unsupported Wayland sessions without one of those working backends stop advertising `display_inventory`, and dynamic capability polling can add/remove the tool through `tools/list_changed`.
- Live GNOME Wayland verification still returns the ASUS eDP-1 through Mutter with the 83-tool desktop surface unchanged.

## 0.2.140 — 2026-10-02

- Windows `create_archive` / `extract_archive` are enabled when the native inbox `tar.exe` (libarchive/bsdtar) backend is available.
- Windows ZIP creation/extraction uses the same validated tar backend as tar-family archives, preserving traversal, link/special-file, expanded-size, staging, post-extraction, and atomic-commit safety checks.
- Archive member names are normalized to portable forward slashes before backend invocation.
- `read_binary` now sizes each returned base64 chunk against the live output cap so the JSON envelope remains parseable under reduced per-call limits; `nextOffsetBytes` reflects the actual returned prefix.
- Public Windows release CI exercises tar.gz, ZIP, and option-like filename round trips. Fully capable Windows now advertises all 83 runtime tools.

## 0.2.139 — 2026-10-02

- `create_archive` and `extract_archive` are now advertised on macOS in addition to Linux.
- The tar verbose-output parser accepts native bsdtar month/day/time rows that omit the year for current-year entries, while retaining the existing archive expanded-size safety checks.
- Public macOS release validation performs a real archive create/extract round trip. Windows archive tools remain intentionally hidden until a separately validated backend exists.
- Tool names and MCP schemas are unchanged; macOS parity rises from 81 to 83 advertised tools on a fully capable host.

## 0.2.138 — 2026-10-02

- `browser_tabs`, `browser_snapshot`, `browser_find`, and `browser_wait` now set `openWorldHint=true` while retaining `readOnlyHint=true` and `idempotentHint=true`.
- This matches MCP 2026-07-28 ToolAnnotations semantics: browser inspection can observe an open world of external web entities even when it does not mutate them.
- The hosted compact browser lane was already open-world because it also contains navigation/action/evaluation operations. The 83 runtime tool names and schemas are unchanged; the annotation digest changes intentionally.

## 0.2.137 — 2026-10-02

- `environment.outputSchema` now matches the real stable runtime payload: `platform`, `arch`, `node`, `cwd`, `home`, `temp`, nullable `shell`, `path_entries[]`, and opt-in sanitized `environment`.
- Removed stale schema fields `hostname`, `release`, `path`, and `env`, which were never emitted by `environmentTool`.
- Regression coverage checks both payload and schema parity. The 83-tool count is unchanged; the tool-surface digest changes intentionally because the schema is corrected.

## 0.2.136 — 2026-10-02

- `installed_apps` now normalizes Windows registry, macOS `system_profiler`, `dpkg-query`, and `rpm` inventories into one structured `data[]` contract with stable app name/version/publisher/path fields.
- Stable top-level `backend`, `count`, `returned`, and `truncated` metadata make result limits explicit and remove platform-specific text parsing from callers.
- Name filtering and de-duplication are shared across platforms. Windows no longer interpolates the filter into PowerShell.
- Public release CI exercises the live native inventory on Linux, macOS, and Windows. Tool names remain unchanged at 83; the output-schema digest changes intentionally.

## 0.2.135 — 2026-10-02

- Linux `audio` status is normalized across `wpctl`, `pactl`, and `amixer` into structured `volume`, `muted`, `action`, and `backend` fields; mutating audio actions re-read and return the verified state.
- Windows Core Audio and macOS audio responses expose the same `action`/`backend` fields.
- The additive `backend` output-schema field changes the tool-surface digest without changing tool names or the 83-tool count.

## 0.2.134 — 2026-10-02

- `power_action delay_seconds` is bounded to 0–90 seconds in schema and runtime validation so a delayed destructive call cannot intentionally outlive the hosted ~110-second device-call lifetime.
- Delayed power actions use the propagated MCP AbortSignal; cancellation clears the timer and stops before any OS lock/sleep/restart/shutdown command is sent.
- A second cancellation check runs immediately before platform dispatch. Regression tests cover pre-cancelled, mid-delay-cancelled, and schema-bound behavior.
- Runtime tool names remain unchanged; this is a safety/correctness tightening of the existing power tool.

## 0.2.133 — 2026-10-02

- Explicit `computer_action type target=window` now keeps top-level window selectors separate from semantic element selectors; `window_id` is never rewritten into the UI-element `id` before `type_text`.
- Auto window fallback uses the same sanitized window-only selector shape, preventing stale UI/browser selectors from hijacking window-scoped text entry.
- Live GNOME/AT-SPI Zenity validation returned the exact Unicode payload after the accessibility edit path. Runtime tool names and schemas are unchanged from 0.2.132.

## 0.2.132 — 2026-10-02

- `computer_action` now exposes `type`, `scroll`, `drag`, and `target=window` in its MCP schema while keeping specialist tools available when the backend is already known.
- Auto `type` uses accessibility-only semantic editing before CDP and never falls through to unverified physical text input merely because a native selector failed.
- Browser DOM typing separates `browser_text` locator semantics from the `text` payload; legacy locator-in-`text` calls remain compatible when `value`/`text_value` carries the payload.
- `browser_action scroll` performs bounded page or nearest-scrollable-ancestor scrolling with the same delta/direction vocabulary as native `scroll`; `computer_action scroll` can route to it automatically.
- Action-specific schemas validate type targets/text, scroll deltas/directions, drag endpoints, and explicit backend/target compatibility before handler execution. Window targets require a window selector; UI/coordinate scroll and drag require target-appropriate fields; browser/OCR drag is rejected before dispatch.
- macOS `service action=list` now uses explicit launchd domains so `scope=user` reads `gui/<uid>` and `scope=system` reads `system`; the old legacy `launchctl list` path could not honor system scope.
- Public macOS release CI exercises the system launchd domain in addition to document/network backends. Runtime tool names remain unchanged at 83.

## 0.2.131 — 2026-10-02

- `network action=summary` is now bounded for Docker-heavy hosts: non-container interfaces are prioritized, at most eight interfaces and four addresses per interface are returned, and count/truncation metadata shows what was omitted.
- `network action=interfaces` remains the complete adapter/address inventory. The MCP schema and tool names remain compatible; stable count/truncation fields are now declared for chaining.

## 0.2.130 — 2026-10-02

- `computer_snapshot` now skips desktop-only probes on headless Linux and returns stable empty/unavailable desktop fields without false error noise. The shared `desktopSessionAvailable()` helper keeps this behavior aligned with live capability discovery.
- Linux `screenshot_region` advertising now uses the same backend resolver as execution: `grim` is Wayland-only, portal capture requires a Wayland portal candidate plus `ffmpeg`, GNOME capture requires `gnome-screenshot` + `ffmpeg`, and X11 uses ImageMagick `import`.
- Wayland + `ffmpeg` alone no longer exposes a screenshot tool that can only fail at runtime. Tool names and MCP schemas remain unchanged.

## 0.2.129 — 2026-10-02

- Linux Desktop capability discovery now requires an active `DISPLAY` or `WAYLAND_DISPLAY`, preventing headless hosts from advertising desktop actions just because helper binaries are installed.
- `launch_app` requires `desktop_session`; `open_path` and `reveal_path` require `desktop_open`, which additionally checks `xdg-open` on Linux.
- AT-SPI/Wayland portal probes are skipped entirely on headless Linux. Browser/CDP and non-desktop capability groups remain independent.
- Tool names and MCP schemas remain unchanged.

## 0.2.128 — 2026-10-02

- Linux `power_action` is advertised only when both `loginctl` and `systemctl` exist, matching the full lock/sleep/restart/shutdown schema instead of exposing a partially unusable tool.
- Linux `network listeners` keeps `ss -lntup` as the preferred backend and changes the `netstat` fallback from `-an` to `-lntu`, excluding established/non-listening connections.
- Tool names and schemas remain unchanged; dynamic capability updates continue to use `tools/list_changed`.

## 0.2.127 — 2026-10-01

- macOS `network listeners` now returns only TCP `LISTEN` rows from the native network table instead of all active connections.
- Established/closing and Unix-domain rows are filtered out, aligning macOS with the documented listener-only contract.
- The macOS release CI runs the routing + listener diagnostics test on `macos-latest`. Tool names and schemas remain unchanged.

## 0.2.126 — 2026-10-01

- macOS `network` route inventory now uses `/usr/sbin/netstat -rn`; the previous generic Unix fallback invoked `route -n`, which on BSD/macOS expects a command and can return usage instead of the table.
- Linux and Windows network backends are unchanged.
- The public macOS release gate executes the real route handler on `macos-latest`. The 83 tool names/schemas remain unchanged.

## 0.2.125 — 2026-10-01

- Windows `audio` now controls the default render endpoint through the native Core Audio `IAudioEndpointVolume` interface hosted by inbox PowerShell `Add-Type`.
- `status` returns the actual 0–100 master level and mute state; `set_volume` is absolute; `mute`/`unmute` use idempotent `SetMute(true/false)` instead of a shared toggle key.
- Windows release CI compiles the interop definition with PowerShell 5.1 on `windows-latest`. No third-party runtime dependency is added and the 83 tool schemas are unchanged.

## 0.2.124 — 2026-10-01

- P3 document capability discovery is cross-platform: Windows uses the native .NET OOXML archive backend, while macOS/Linux require both `zip` and `unzip` before advertising the XLSX/DOCX editor tools.
- `read_document` and `pdf_action` remain discoverable on supported desktop platforms even without an OOXML archive backend; DOCX/XLSX read attempts still fail closed at execution time when extraction is unavailable. `edit_spreadsheet` and `edit_document` explicitly require `ooxml`.
- Windows and macOS release CI run real candidate XLSX/DOCX create/read round trips before publication. The 83-tool names and schemas are unchanged.

## 0.2.123 — 2026-10-01

- The compact local MCP facade now tracks live capability changes after startup. It advertises `tools.listChanged`, refreshes grouped input/output schemas, and adds or removes domains such as `control_browser` when loopback CDP becomes available or unavailable.
- Compact and granular capability polling now serializes discovery passes so a slow probe cannot overlap the next interval and apply a stale capability result out of order.
- The underlying 83 granular runtime tool names, input/output schemas, annotations, and handlers remain unchanged from 0.2.122.

## 0.2.122 — 2026-09-30

- No runtime tool names, schemas, or device-side implementations change in this release. The runtime package version remains in lockstep with the Windows bootstrap release, which pins the private Windows Node execution engine for reproducible installs.

## 0.2.121 — 2026-09-29

- record_screen gains a GNOME Shell Screencast backend for GNOME Wayland, so a native GNOME desktop no longer needs wf-recorder merely to advertise and perform bounded screen recording. The backend keeps start/stop on one D-Bus connection and produces WebM.
- Capability discovery probes ScreencastSupported fail-closed, caches the result for 15 seconds, and coalesces concurrent probes before tools/list_changed can expose the capability. Existing wf-recorder, X11 ffmpeg, AVFoundation and gdigrab paths remain available.
- Explicit recording destinations must use an extension matching the actual container (.webm for native GNOME Wayland, .mp4 for the other current backends).

## 0.2.116 — 2026-09-29

- Linux Wayland `list_windows` stops its AT-SPI inventory traversal at top-level windows instead of walking descendant controls. On the verified ASUS desktop this kept the same 13 stable window records while cutting the call from roughly 7.2 seconds to roughly 2.1 seconds; `computer_snapshot` first-look latency fell from 7.50 seconds to 2.45 seconds in the same state.
- XWayland refresh/merge behavior, bounds, stable IDs and window actions are unchanged. Runtime tool names, schemas and annotations are unchanged from 0.2.115.

## 0.2.115 — 2026-09-28

- Reconnect timer scheduling now exposes the existing finite upper bound as an explicit control-flow guard at the `setTimeout` sink, satisfying CodeQL without changing reconnect delay semantics.
- Runtime package repository metadata now uses the project release URL `https://github.com/antonbaider/remcp`. Tool names, schemas, annotations, and runtime behavior are otherwise unchanged from 0.2.114.

## 0.2.114 — 2026-09-27

- `extract_archive` writes each regular-file overlay into an exclusive no-follow temporary inode beside the destination and commits it with atomic `rename()`, removing the check-then-truncate filesystem race while preserving existing-file overlay semantics and unrelated destination contents.
- Runtime tool names, input schemas, and output schemas are unchanged from 0.2.113.

## 0.2.113 — 2026-09-26

- No runtime tool names, schemas, or device-side tool implementations change in this release. The runtime package version remains in lockstep with the hosted/client release while relay heartbeat, reconnect admission, telemetry cadence, gateway capacity, and production load-safety are hardened.

## 0.2.112 — 2026-09-25

- Linux EIS absolute pointer motion converts desktop-wide coordinates into the selected libei region before dispatch and keeps the current pointer device when it remains valid, eliminating accepted-but-undelivered absolute moves.
- Wayland portal drag-and-drop uses one region-safe target transition while pressed, then reasserts the final target before release so `pointerdown → pointermove → pointerup` remains intact.
- The live computer-use smoke is serialized per user to prevent concurrent desktop-input races; the final ASUS GNOME Wayland run passed 82/82 checks. Runtime tool names and schemas are unchanged.

## 0.2.111 — 2026-09-25

- `read_document` reads `.xlsx` files again while `allowedRoots` confinement is enabled: the reader no longer re-enters its own temp staging path through the allowlist.
- Linux window inventory refreshes X11 rows after the AT-SPI walk, window selectors resolve X11/XWayland targets without a full semantic rebuild, and `window_action focus` verifies direct XWayland activation before falling back to portal cycling. Runtime tool names and schemas are unchanged.

## 0.2.110 — 2026-09-25

- Bulk handlers (`read_multiple_files`, `read_files`, `replace_in_files`, `write_files`, `copy_paths`, `move_paths`, `delete_paths`, `create_archive`) and the directory walk now honour client cancellation between items, so an aborted call stops at the next item boundary instead of finishing on the device; single-file and external-tool (`tar`/`unzip`) operations remain atomic and are not interrupted mid-step.
- A file with more than one hard link now produces one warning per path: path-based confinement cannot see a shared inode, and refusing would break backup and dotfile layouts.
- Runtime tool names, input schemas and output schemas are unchanged.

## 0.2.109 — 2026-09-25

- Linux file reads and recursive permission changes retain descriptor-bound parent traversal for the full operation; proc-fd anchored captures remain readable without reopening the path lexically.
- Linux directory walks, listings, and search sessions pin allowed roots and parent descriptors, including bulk reads and edits, so ancestor swaps cannot redirect traversal.
- `record_screen` publishes from private staging and anchors Linux destination parents; XDG portal screenshots use no-follow copying, reject symlink source/destination paths, and no longer delete an untrusted portal-returned URI.
- Production CDP sessions reject dead sockets, recursively guard child targets and evict failed guarded new-tab sessions. Runtime tool names and schemas are unchanged.

## 0.2.108 — 2026-09-25

- Standalone production runtimes keep browser control disabled unless explicitly enabled; the authenticated paired agent enables its owned local runtime. IP-literal production allowlisting and persistent CDP guards cover page and worker sessions, delayed navigation, redirects, and subresources.
- Archive and document operations use descriptor-bound Linux traversal where available; macOS/Windows preserve bounded source snapshots, canonical confinement, link/special-file rejection, and atomic staging through portable filesystem APIs instead of losing document/archive tools.
- Linux semantic scroll/drag targets refresh accessibility geometry, and empty AT-SPI snapshots retry once before using the conservative depth fallback. Runtime tool names and schemas are unchanged.

## 0.2.106 — 2026-09-22

- Wayland EIS records the emulated device used for each button press and sends the matching release through that same device, preventing cross-region/device drags from losing `pointerup`.
- Portal drag-and-drop adds source settle time plus bounded intermediate absolute motion events; live ASUS DOM read-back verified the complete `down → move → … → up` gesture.
- Semantic-target scroll validation moves to a known visible target before wheel injection, and Wayland `screenshot_region` prefers `grim` or GNOME Screenshot before the interactive portal when available.
- Current-tree validation passed 215/215 runtime tests and the full 80/80 live ASUS computer-use smoke.
- macOS runtime code and runtime tool names/schemas are unchanged from 0.2.105.

## 0.2.105 — 2026-09-22

- macOS top-level window IDs include a snapshot generation and retain cached app/title/bounds identity, so a changed process-local window index cannot silently retarget an action.
- Older cached handles recover the same unambiguous window after reorder; stale, fabricated, expired, or ambiguous handles fail closed and require `list_windows` refresh.
- Unit/regression coverage verifies generation-scoped IDs, PID consistency, legacy/fabricated handle rejection, and fail-closed stale-handle behavior.
- Runtime tool names and schemas are unchanged from 0.2.104.

## 0.2.104 — 2026-09-22

- Fresh installations default the narrow catastrophic-command guardrail to `block`; ordinary development, file, Git, package-manager, Docker, database, browser, and document workflows remain available.
- Explicit `warn`, `allow`, and unrestricted/godmode remain operator-controlled local opt-ins.
- Added an isolated 73-scenario Desktop Commander compatibility smoke matrix; all 73 scenarios pass with zero guardrail false positives, while genuinely catastrophic host power/destructive commands remain blocked before execution.
- Wayland portal pointer clicks now keep a 60 ms button-down interval before release so a transport-level success is not collapsed into a zero-duration gesture; the fix passed three consecutive full 80/80 live ASUS smoke runs.
- Runtime tool names and schemas are unchanged from 0.2.103.

## 0.2.103 — 2026-09-22

- Native Wayland `window_action` targets exact PID/title Accessibility windows for `close` and verifies that the requested window disappeared.
- Shortcut-backed Wayland window actions require verified focus on the exact requested window before minimize, maximize, move, resize, or close proceeds; ambiguous targeting fails closed.
- Live smoke coverage isolates XDG open/reveal handlers and stabilizes browser input focus without changing the runtime tool surface.
- Verified on GNOME Wayland with 80 passing computer-use checks and a two-window isolation proof: target A closed while sibling B stayed open.

## 0.2.102 — 2026-09-22

- `runWithInput` installs a stdin error handler before writing input, so an early child pipe close is returned as a `ToolError` instead of an uncaught `EPIPE` that can terminate the runtime.
- A failed input pipe now terminates the child before rejecting, preventing a rejected call from leaving an orphan process behind.
- Empty input closes stdin without a zero-byte write, reducing races with short-lived subprocesses.
- Added a deterministic closed-stdin regression and stress coverage; runtime tool names and schemas are unchanged.

## 0.2.101 — 2026-09-22

- macOS `record_screen` resolves FFmpeg from standard Homebrew locations when launchd's minimal `PATH` cannot see it.
- AVFoundation screen capture now enumerates devices and selects the actual `Capture screen` index instead of assuming input 1.
- Capability discovery stays conservative: no recorder backend means no `record_screen`; Linux Wayland still requires `wf-recorder`.
- Added regression coverage for Homebrew discovery and real-world AVFoundation ordering where input 1 is OBS Virtual Camera and the screen is input 3.

## 0.2.100 — 2026-09-22

- Wayland portal-backed region screenshots clip compositor window bounds to the visible virtual desktop before FFmpeg cropping.
- Portal crop geometry translates negative virtual-desktop origins and scales logical coordinates to the captured PNG dimensions.
- Partially visible windows return the visible pixels with an explicit clipping summary; fully invisible regions fail closed.
- Added regressions for oversized/off-screen windows and multi-monitor scaling, plus a real GNOME Wayland 931×910 → 931×900 capture proof.

## 0.2.99 — 2026-09-22

- Lockstep runtime republish for the release-pipeline catalog synchronization fix.
- Runtime handlers and schemas are unchanged from 0.2.98: `pdf_action info` fallback exposes numeric `annotation_count`, and the live desktop smoke treats `record_screen` as capability-conditional.
- 0.2.98 was published publicly but not deployed by the private production pipeline because its stale hosted catalog was caught fail-closed before rollout.

## 0.2.98 — 2026-09-22

- `pdf_action info` fallback exposes numeric `annotation_count` instead of violating the declared `annotations` array output contract.
- Added outputSchema validation coverage for the no-`pdfinfo` fallback path.
- Live desktop smoke treats `record_screen` as capability-conditional and verifies every tool actually advertised by the runtime.
- Tool names remain unchanged.

## 0.2.97 — 2026-09-22

- Native GNOME Wayland `move`, `resize`, and `move_resize` no longer trust a portal drag as proof of success.
- Window geometry is re-read after each gesture and must match the requested coordinates/size within a bounded tolerance; otherwise the action fails closed.
- `move_resize` confirms the move before computing the resize gesture. Tool names and schemas remain unchanged.

## 0.2.96 — 2026-09-22

- Keeps readable search matches when an unreadable descendant is encountered while surfacing a warning.
- Makes the regression backend-neutral so both ripgrep and the built-in scanner are validated consistently.
- Supersedes the failed unpublished 0.2.95 tag; runtime behavior is otherwise unchanged from that candidate.

## 0.2.95 — 2026-09-22

- Search sessions preserve readable matches when ripgrep encounters unreadable descendant paths, reporting the partial traversal problem as a warning instead of a fatal session error.
- The dependency-free fallback scanner now skips unreadable descendant directories/files with the same warning semantics.
- Requested-root failures and non-traversal ripgrep errors still fail closed.
- Added ripgrep and fallback regressions; runtime tool names and schemas remain unchanged.

## 0.2.94 — 2026-09-22

- Replaced DOCX/PDF regex-heavy extraction with bounded scanners and added adversarial parser regressions.
- Browser actions pass user-controlled values through structured CDP arguments instead of interpolating them into executable JavaScript.
- File/search/screenshot/hash operations validate and consume the same open descriptor, using `O_NOFOLLOW` where supported to prevent symlink-swap/check-then-use races.
- Temporary desktop captures and telemetry marker creation are now descriptor-bound or atomic.
- Tool schemas and the 83 granular runtime operations remain unchanged.

## 0.2.93 — 2026-09-21

- Lockstep release for the device client's fresher npm metadata revalidation during exact release updates.
- Runtime handlers, schemas, the 83 granular operations, and compact/granular stdio behavior are unchanged.
- The client still installs the runtime as the trusted exact release pair; this patch only changes how npm metadata is refreshed before installation.

## 0.2.92 — 2026-09-21

- Lockstep documentation release for the hosted 10-tool native-only production contract.
- Generated/public tool references now omit dormant widget helpers from current production tables while documenting the optional 15-tool widget-enabled mode separately.
- Runtime handlers, schemas, the 83 granular operations, and compact/granular stdio behavior are unchanged.

## 0.2.91 — 2026-09-21

- Lockstep release for the hosted server's temporary custom-widget disablement.
- Runtime handlers, schemas, and the 83 granular operations are unchanged.
- Local compact/granular stdio behavior is unchanged; the production change is limited to hosted discovery and presentation policy.

## 0.2.90 — 2026-09-21

- Updated README tool-count documentation to the current 15 hosted / 10 model-visible / 5 app-only / 83 granular runtime architecture.
- Clarified the separate compact local stdio surface of up to 8 tools.
- Added regression coverage that rejects obsolete 94/91 hosted counts.
- Runtime behavior and tool schemas are unchanged; lockstep documentation patch at `0.2.90`.

## 0.2.89 — 2026-09-21

- EIS direct typing preflights every character before dispatch, so unsupported Unicode fails before any partial keyboard mutation.
- Added regression coverage proving `abc✓` sends zero EIS events before the ASCII-only error.
- Compact and granular runtime catalogs remain unchanged; lockstep patch release at `0.2.89`.

## 0.2.88 — 2026-09-21

- Added a real compact stdio façade over the same runtime handlers: `read_file` plus up to seven capability-filtered `verb_noun` domain tools.
- Grouped operations keep their original closed schemas and dispatch through `invokeTool`, so the compact surface changes discovery, not execution or permissions.
- The normal paired-agent runtime remains the granular 83-operation capability-aware server.
- Added compact-catalog parity and end-to-end stdio tests.

## 0.2.87 — 2026-09-21

- macOS `event_log` now streams only the requested head lines from `log show` and terminates the child once the limit is reached.
- Added a bounded child-process line reader with UTF-8-safe decoding, timeout and byte caps, plus regression coverage for noisy output.
- Runtime tool schemas and the 83-tool release catalog are unchanged.

## 0.2.86 — 2026-09-21

- Runtime capability remains the same 83 granular operations; this patch changes hosted tool metadata only.
- No runtime schema, permission, handler, or operation name changed.
- Lockstep patch release with the ReMCP client/server at `0.2.86`.

## 0.2.85 — 2026-09-21

- Runtime capability remains 83 granular tools; no device-side operation is removed or renamed in this patch.
- The hosted server now groups those operations into a compact typed discovery façade while dispatch still validates and executes the original per-operation runtime schemas.
- Lockstep patch release with the ReMCP client/server at `0.2.85`.

## 0.2.84 — 2026-09-21

- `edit_document` can create a new DOCX with `create=true`, refusing to overwrite an existing destination.
- `edit_spreadsheet` can create a new XLSX workbook with an optional first-sheet name and existing cell/range/formula edits.
- Added OOXML creation, overwrite-safety, invalid-sheet-name, schema/output, and read-back regression coverage; the runtime catalog remains 83 tools.

## 0.2.83 — 2026-09-21

- Linux X11 `record_screen` capability now requires both `ffmpeg` and a real `DISPLAY`; headless hosts no longer advertise a recorder that will fail.
- The runtime no longer invents `:0.0` for headless X11 calls and fails closed with a clear display requirement before ffmpeg runs.
- `wf-recorder` is selected only for actual Wayland sessions.
- Regression coverage locks the headless capability and handler behavior; lockstep patch release at `0.2.83`.

## 0.2.82 — 2026-09-21

- Clarified `set_config_value` routing so local runtime preferences stay separate from hosted account-level `device_action` administration.
- Runtime functionality remains at 83 release tools; this release keeps client/runtime versions in lockstep with the hosted MCP catalog consolidation.

## Unreleased

## 0.2.81 — 2026-09-21

- `record_screen` is advertised only when the current OS/session has a recorder backend the runtime can actually invoke.
- macOS/Windows require `ffmpeg`; Linux Wayland requires `wf-recorder + timeout`; Linux X11 requires `ffmpeg`.
- Availability errors are platform-specific, and regression coverage locks the capability matrix.
- Lockstep patch release with the ReMCP client/server at `0.2.81`.

## 0.2.80 — 2026-09-21

- Wayland `type_text` can replace text in an inactive explicitly targeted native window without compositor focus when exactly one editable accessibility control is present.
- Ambiguous or missing editables are never guessed; key/clipboard/Enter fallbacks retain verified window-focus requirements.
- Tool descriptions now explain the semantic window-target path so agents do not request unnecessary focus before accessibility replacement.
- Lockstep patch release with the ReMCP client/server at `0.2.80`.

## 0.2.79 — 2026-09-21

- Explicit Wayland keyboard and key-by-key text input now focuses and verifies the requested target window before dispatch, with bounded direct window cycling and verified fallbacks.
- Native Wayland cursor telemetry fails closed instead of trusting stale XWayland `xdotool` coordinates; `computer_snapshot` keeps that capture non-fatal and structured.
- Regression coverage is headless-safe while still enforcing the snapshot normalization/error contract.
- Lockstep patch release with the ReMCP client/server at `0.2.79`.

## 0.2.77 — 2026-09-21

- Fixed `browser_action` typing so the documented `text` argument reaches CDP `Input.insertText` with Unicode intact; `value` and `text_value` remain compatible aliases.
- Clarified the browser action schema so agents use `text` for typing and reusable selectors from `browser_find`.
- Lockstep patch release with the ReMCP client/server at `0.2.77`.

## 0.2.76 — 2026-09-21

- `browser_find(text=...)` ranks exact semantic targets ahead of broad ancestor text containers, prefers actionable/semantic nodes, and de-duplicates nested matches before applying the result limit.
- Native `h1`–`h6` elements derive the `heading` role, improving browser text targeting and follow-up actions.
- Lockstep patch release with the ReMCP client/server at `0.2.76`.

## 0.2.63 — 2026-09-20

- Lockstep MCP Apps production-surface release with the ReMCP client/server at `0.2.63`; device runtime tool behavior is unchanged from `0.2.62`.

## 0.2.62 — 2026-09-20

- Lockstep skill-routing metadata release with the ReMCP client at `0.2.62`; runtime tool behavior is unchanged from `0.2.61`.

## 0.2.61 — 2026-09-20

- Lockstep plugin/web branding release with the ReMCP client at `0.2.61`; runtime tool behavior is unchanged from `0.2.60`.

## 0.2.60 — 2026-09-20

- Lockstep canonical-branding release with the ReMCP client at `0.2.60`; runtime tool behavior is unchanged from `0.2.59`.

## 0.2.59 — 2026-09-20

- Tool descriptions now make routing boundaries explicit across overlapping filesystem, search, process, system, desktop, diagnostics, and document operations so AI hosts prefer the narrowest semantic tool instead of broad shell or fallback tools.
- Wayland absolute pointer delivery uses the EIS helper path and avoids stale cached-position assumptions when falling back, improving deterministic desktop input on GNOME/Wayland.
- Lockstep patch release with the ReMCP client at `0.2.59`.

## 0.2.58 — 2026-09-20

- `computer_snapshot` normalizes partial platform-capture failures into schema-stable collections/objects and bounded `{ source, message }` errors instead of leaking error strings into structured output.
- Output-budget pruning preserves the structured snapshot error contract, and browser snapshot fallbacks reject invalid/error-shaped payloads.
- Dynamic browser/CDP capability groups now toggle registrations in one batch and emit one `tools/list_changed` notification per transition, preventing concurrent stdio notification writes from exceeding Node's listener limit.
- Lockstep patch release with the ReMCP client at `0.2.58`.

## 0.2.57 — 2026-09-20

- ZIP extraction recognizes Info-ZIP `unzip` on Debian/Ubuntu by probing it with `-v`, fixing the false “unzip is not installed” error reproduced during physical 76-tool package verification.
- Lockstep patch release with the ReMCP client at `0.2.57`.

## 0.2.56 — 2026-09-20

- Lockstep patch release with the ReMCP client at `0.2.56`; the runtime tool implementation is unchanged from `0.2.55`.

## 0.2.55 — 2026-09-20

- Lockstep patch release with the ReMCP client at `0.2.55`; the runtime tool implementation is unchanged from `0.2.54`.

## 0.2.54 — 2026-09-20

- Lockstep patch release with the ReMCP client at `0.2.54`; the runtime tool implementation is unchanged from `0.2.53`.

## 0.2.53 — 2026-09-20

- Lockstep patch release with the ReMCP client at `0.2.53`; the runtime tool implementation is unchanged from `0.2.52`.

## 0.2.52 — 2026-09-20

- `computer_snapshot.active_window` is nullable when native accessibility state cannot be matched to the platform's top-level window enumeration, preventing valid macOS snapshots from failing structured output validation.
- Lockstep patch release with the ReMCP client at `0.2.52`.

## 0.2.51 — 2026-09-20

- Linux AT-SPI text/focus operations reject explicit false results, `type_text method=accessibility` remains accessibility-only, and semantic browser text failures direct callers to `browser_action` rather than reporting an unverified paste as success.
- GNOME Wayland drag requires the consent-backed Remote Desktop portal instead of unreliable XTEST/xdotool delivery.
- PDF `read_document` falls back from the built-in parser to local `pdftotext` when embedded fonts prevent direct decoding, while preserving the existing no-text error when neither path extracts content.
- Lockstep patch release with the ReMCP client at `0.2.51`.

## 0.2.50 — 2026-09-20

- Lockstep release with the ReMCP client after the hosted MCP/plugin contract was hardened for current OpenAI/MCP Apps requirements.
- Computer-use tools retain the 83-tool runtime surface with AI-oriented descriptions, conditional JSON Schema validation, structured outputs, dynamic capability advertising, and semantic Accessibility/DOM-first routing.
- `browser_navigate` adds `action=new_tab` so CDP automation can create the first page target without a shell/browser-address-bar workaround.
- Live Linux verification covers Tesseract OCR targeting, XDG RemoteDesktop keyboard/pointer input, Unicode `type_text`, and the complete 39-tool computer-use smoke.

## 0.2.49 — 2026-09-20

- Terminal process tools now return schema-validated structured session state, output ranges, match results and termination facts alongside their human-readable text.
- The runtime catalog and hosted tool contract align on bounded structured outputs and accurate read-only/destructive/idempotent/open-world annotations for the expanded computer-use surface.
- Preview references remain optional presentation metadata rather than replacing the source result used for model reasoning.
- Lockstep patch release with the ReMCP client at `0.2.49`.

## 0.2.48 — 2026-09-20

- Migrate the local stdio runtime to the official `@modelcontextprotocol/server` v2 serving entry while preserving legacy 2025-era client compatibility.
- Add negotiated MCP `2026-07-28` support, including `server/discover`, cache hints, full structured output validation, and subscription-based `notifications/tools/list_changed` delivery.
- Keep the legacy `@modelcontextprotocol/sdk` and modern `@modelcontextprotocol/client` packages dev-only so CI continuously proves both protocol eras against the same runtime.
- Add optional Tesseract-backed OCR inside `computer_snapshot`/`computer_action`, including bounded word/line boxes and HiDPI/multi-monitor coordinate mapping, without adding another MCP tool or production dependency.
- Added 39 computer-use tools: native desktop/window automation, accessibility UI inspection/actions, browser CDP, diagnostics, and lightweight DOCX/XLSX/PDF operations.
- Live `tools/list` now advertises only capabilities available on the current operating system and sends `notifications/tools/list_changed` when the capability set changes; `--print-tools` remains the stable full 83-tool release contract.
- Added high-level `computer_snapshot` and `computer_action` primitives so agents can prefer semantic Accessibility/DOM targets and fall back to coordinates/screenshots only when necessary.
- Chrome DevTools Protocol endpoints are restricted to loopback addresses. New filesystem/document operations continue through the existing resolved-path allowlist, and launch/service/power operations reuse the runtime command policy.
- Fixed metadata output truncation once the JSON tool contract exceeded the operating-system pipe buffer by waiting for stdout writes to flush before exit.
- Terminal session tools now expose schema-validated structured `pid`, status, exit information, output ranges/matches, and session lists alongside their human-readable text, so hosted agents can chain process calls without parsing prose.
- Tool descriptions now state the intended routing boundary for exact-path vs glob reads, singular vs batch filesystem operations, full-screen vs targeted/semantic screenshots, and local runtime settings vs hosted device labels.
- Desktop action schemas and common guards now reject targetless `ui_action`/`window_action`, coordinate-less pointer moves, zero-motion scrolls, incomplete cross-backend `computer_action` targets, and connectivity tests without host/port before platform adapters can act. Empty `ui_find`/`browser_find` calls are redirected to their snapshot tools, and `wait_for_ui` requires an explicit state/condition instead of silently acting as a no-op.
- `take_screenshot` is correctly advertised as non-read-only/non-idempotent because kept or oversized captures can persist timestamped files; selector-scoped `browser_snapshot` screenshots restore the original page scroll position before returning so the inspection path remains read-only.
- No browser/document rendering stack was added; the runtime remains dependency-light and uses native OS facilities plus existing qpdf/poppler/zip helpers when available.

## 0.2.47 — 2026-09-19

- Lockstep release with the ReMCP client. Runtime behavior is unchanged from 0.2.46; the client now recovers from transient HTTP handshake failures and migrates Linux systemd services to a stable launcher independent of nvm/Hermes prefixes.

## 0.2.46 — 2026-09-19

- Lockstep release with the ReMCP client. Runtime behavior is unchanged from 0.2.45; the client makes all macOS service restarts use a detached launchd handoff so commands initiated from inside the agent cannot terminate their own updater or settings operation.

## 0.2.45 — 2026-09-19

- Lockstep hotfix with the ReMCP client. Runtime behavior is unchanged from 0.2.44; the paired release fixes macOS self-update handoff so a client update launched from inside ReMCP cannot kill its own repair process.

## 0.2.44 — 2026-09-19

- Lockstep compatibility release with the ReMCP client. Runtime behavior is unchanged from 0.2.43; the pair stays on one immutable version while the client adds versioned config migrations and cross-platform background-service recovery for legacy installations.

## 0.2.43 — 2026-09-19

- Lockstep patch release with the ReMCP client. Runtime behavior is unchanged from 0.2.42; the release keeps client and runtime on the same immutable version while the client fixes automatic reconnect after a temporary device pause.

## 0.2.36 — 2026-09-18

- Documentation and runtime introspection now describe the current 44-tool local surface instead of
  older 35/43-tool snapshots.
- `get_runtime_info` explicitly distinguishes its read-only report from the four preferences that
  `set_config_value` may change. Access roots, blocked commands, the command guardrail, shell,
  write limit, runtime name and unrestricted mode remain local to the computer.
- Package/review documentation now matches the published runtime dependencies and the current
  trusted-publishing release flow.

## 0.2.34 — 2026-09-18

- Lockstep security release with the ReMCP client. Runtime behavior is unchanged from 0.2.33.

## 0.2.33

- Linux Wayland screenshots now use the standard XDG Desktop Portal before compositor-specific
  command-line fallbacks. The runtime subscribes to the portal response before requesting the
  capture, handles fast and legacy request handles without losing the signal, respects an explicit
  cancellation, and cleans the portal-created intermediate PNG after copying it.

## 0.2.30

- **Unrestricted mode.** `REMCP_RUNTIME_UNRESTRICTED=1` (or `"unrestricted": true` in `runtime.json`,
  or `remcp godmode on`) lifts the access roots, the configured command blocklist and the
  catastrophic-command guardrail for this computer. It is not settable through MCP: `set_config_value`
  still accepts only the four preferences it lists, so a model cannot widen its own reach.
  `get_runtime_info` reports `policy.unrestricted` and says how to turn it off. Size limits
  (`maxWriteBytes`, `maxOutputBytes`, line limits) are unchanged, and commands still run as the user
  the agent runs as.

## 0.2.29

- Screenshot failures on GNOME Wayland name the tool that works (`gnome-screenshot`); previously the
  message suggested `grim`, which cannot read a GNOME session at all.

## 0.2.26

- Screenshot failures explain the platform's own gate: Screen Recording on macOS, an interactive
  session on Windows, `grim`/`gnome-screenshot` on Wayland, and "no graphical session" on a server.
- A PNG above the inline limit is saved on the computer and the result says how to fetch it in
  chunks, instead of failing the call.

## 0.2.25

- `EACCES`/`EPERM`/`EROFS`/`ENOSPC`/`EBUSY` from the file system are explained instead of printed
  raw: macOS privacy folders (Full Disk Access for the exact `node` binary), Windows Controlled
  folder access, Linux ownership, read-only mounts and full disks. Every filesystem failure in the
  runtime goes through it.

## 0.2.20

- `set_config_value`: a model may change this runtime’s own preferences (telemetry opt-out, read
  and buffer line limits, result size) while it is running; the change applies immediately and is
  saved to runtime.json. Access roots, blocked commands, the command guardrail, the shell and the
  write limit stay with the person at this computer and are refused by the tool.

## 0.2.16

- Mark cursor-consuming `read_process_output` as non-idempotent so clients do not assume retries
  replay the same output.

## 0.2.11

- Version lockstep with the client.


## 0.2.10

Tool-call reliability fixes found by the second audit round.

- `apply_patch` accepts `diff -u` headers that carry a tab and timestamp (the timestamp is not part
  of the file path), treats a blank line inside a hunk as an empty context line instead of dropping
  it, and drops trailing empty context lines the diff's own line counts say are not part of the hunk.
- The output budget now bounds the serialised frame, not the raw bytes: a control character becomes
  six bytes once JSON-escaped, so an ANSI-heavy result used to pass the check and still exceed the
  transport limit, closing the connection mid-call.
- `read_file`, `read_binary`, `read_image` and `hash_file` refuse anything that is not a regular
  file, so a FIFO cannot hang a call and a device node cannot flood it.
- Tree walks report the directories they could not read instead of silently returning a partial
  result, `read_files` reports the real number of matches, `set_permissions` reports per-path
  failures instead of stopping at the first one, and a glob character class with an invalid range
  falls back to a literal match instead of throwing out of the tool.

## 0.2.7

Security and correctness fixes for the device runtime.

- **Symlink confinement fixed.** `read_files`, `replace_in_files` and `set_permissions` walked a
  tree with `stat`, which follows symbolic links, and never re-checked the children they collected.
  A directory symlink inside an allowed root could therefore be read *and rewritten* outside it.
  Traversal now uses `lstat`, never follows a link, and re-resolves every collected path through
  the same confinement check a single-file call uses.
- **Large results no longer kill the runtime.** The inline image limit is 4 MiB instead of 8 MiB:
  base64 costs a third more bytes and the MCP stdio client drops the connection above 10 MB, which
  used to restart the runtime in the middle of a call. The text budget is shared between `content`
  and `structuredContent`, which carry the same string.
- **`apply_patch` inserts zero-context hunks at the right line**: `@@ -N,0 +M,K @@` inserts *after*
  line N, and the previous calculation applied every such hunk one line early while reporting
  success.
- **Glob patterns honour `[abc]`, `{a,b}` and `?`**: character classes and brace alternatives were
  escaped into literal text and matched nothing, and `?` could match a directory separator.

## 0.2.3

Full surface and review-aligned annotations. (0.2.0 was published from an earlier snapshot that
carried 23 tools; 0.2.1 is the release that matches this repository.)

- 37 tools: bulk reads and writes (`read_files` by glob, `write_files` for many files at once), binary transfer in both directions (`read_binary`, `write_binary`, base64 chunks),
  archives (`create_archive`, `extract_archive` for tar, tar.gz, tar.bz2, tar.xz, zip), screenshots
  (`take_screenshot`), `read_image`, `hash_file`, `diff_files`, `replace_lines`, `replace_in_files`,
  `move_to_trash`, `get_system_info`, `wait_for_process_output`, runtime introspection, and a glob
  filter on `list_directory`;
- no approval step anywhere: writes replace by default, moves and copies replace the destination,
  `replace_in_files` applies immediately, and `dry_run` is opt-in for callers who want a preview;
- `dangerousCommands` defaults to `warn`: a catastrophic command runs and the result carries a note,
  with `allow` for silence and `block` to refuse;
- annotations say what the tools do: 19 read-only, 14 destructive (including the tools that replace a
  destination by default), 2 open-world;
- crash-resistance: a bad shell, a closed stdin, a stream with no newlines, a dead parent, or an
  unparseable `runtime.json` cannot leave a device silently offline;
- `read_process_output` offsets are documented and implemented as zero-based line numbers, ranged
  reads no longer consume the new-output cursor, and reads never sleep over buffered data;
- the contract commands work with no dependencies installed, so CI can diff the advertised tool
  surface against the published tarball.

## 0.2.0

First feature-complete first-party release. ReMCP no longer needs to install an upstream MCP server
on a user's computer.

Tools (23, up from 19):

- add `copy_file` with an explicit `overwrite` flag;
- add `wait_for_process_output` so a model can wait for a pattern instead of polling
  `read_process_output`;
- add read-only `get_runtime_info` and `get_runtime_stats`;
- `edit_block` falls back to whitespace-tolerant matching when the exact block is not found, reports
  when it did, and still refuses ambiguous matches; `allow_fuzzy: false` keeps it strict.

Security:

- `allowedRoots` is now enforced against the resolved real path of the deepest existing ancestor.
  Before this release a symlink inside an allowed root (`<allowed>/link -> /etc`) passed the lexical
  prefix check and allowed reads, writes, searches, and listings outside the allowed directories.
- add a built-in catastrophic-command guardrail (`dangerousCommands: block|warn|allow`) covering
  filesystem formatting, raw block-device writes, repartitioning, host power control, fork bombs,
  root-path recursive deletion, root chmod/chown, history wiping, and Windows disk destruction;
- add `maxWriteBytes` so a single write cannot fill the disk through the relay;
- `kill_process` refuses the ReMCP agent process in addition to pid 1 and the runtime itself;
- blocked-command matching is case-insensitive and whitespace-normalized.

Usage metrics:

- opt-out metrics for tool names, durations, outcomes, and session counts, with a whitelisted event
  schema that cannot carry paths, commands, arguments, or output;
- delivered as an MCP notification to the paired agent only - no telemetry endpoint, no install ping,
  no postinstall script, no third-party processor, no remote feature flags;
- one-time notice on first run, `--describe` reports the state, `remcp telemetry off` disables it.

## 0.1.0

Initial runtime: 19 tools for files, search, terminal sessions, and processes, with one dependency
(`@modelcontextprotocol/sdk`), no postinstall script, and no network calls.
