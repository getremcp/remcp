# Device-to-client encryption

ReMCP supports authenticated [RFC 9180 HPKE](https://www.rfc-editor.org/rfc/rfc9180) between a paired device and an independently trusted local MCP client or browser. HPKE is opt-in through owner-approved enrollment of the paired device and client. The owner's screen page selects encrypted control first. The negotiated encrypted tool path sends opaque ciphertext through the hosted relay. In the standard path, ordinary MCP/workspace calls use HTTPS/WSS transport security and the backend can process their plaintext. An installed E2EE identity does not change that default.

The encrypted tool path uses authenticated P-256 DHKEM, HKDF-SHA256 and AES-256-GCM to protect tool requests, arguments, results and errors. Device identity, pairing binding, direction, session, call, boot epoch and chunk metadata are authenticated. Application-level replay ledgers, expiry, chunk limits and duplicate-call rejection are implemented; HPKE **alone** does not provide replay protection.

## Which traffic is protected?

| Path | Protection | Can the hosted relay/backend access tool payload plaintext? |
| --- | --- | --- |
| Hosted ChatGPT/MCP, standard TLS file/terminal workspace surfaces, browser inspection, diagnostics, telemetry, Docker and Kubernetes | HTTPS/WSS (TLS) | **Yes**; not device-to-client E2EE |
| Independently enrolled local `remcp mcp --device <UUID>` client | Authenticated HPKE for encrypted tool requests/results, inside TLS | **No**, for requests actually using the encrypted bridge; the authorized client and device can read them |
| Browser encrypted device tools, including Files on Linux/macOS/Windows x64 and browser Terminal | Browser/device HPKE after independent pinning and enrollment | **No**, for a successfully verified encrypted operation; delivered browser JavaScript and endpoint remain trusted |
| Vision+ screen media | WebRTC DTLS-SRTP; TURN forwards media ciphertext | Media transport encryption is **not** evidence of HPKE protection for other workspace tool calls |
| Encrypted desktop control/SDP/ICE | Authenticated HPKE on enrolled control RPC/SDP and browser ICE configuration; WebRTC on media | Only the approved encrypted control path has HPKE protection |
| Account, device inventory, access rules and usage history | HTTPS/WSS and server access controls | **Yes**; this information is required by the service |
| Server-side encrypted notes or saved screenshots | Backend-managed encryption at rest | **Yes**, after authorized server-side decryption; not device-to-client E2EE |

The service can still observe device identity/membership, routing, traffic timing, packet length and transport state. E2EE does not protect data after an authorized client/device decrypts it, stop a compromised endpoint or make a browser immune to malicious same-origin JavaScript.

**Release boundary:** the stricter per-tool read grants below describe this source revision. Earlier installed releases (including `v0.2.263`) may permit an unscoped read peer to use tools marked `readOnlyHint:true`; upgrade to a verified release containing the hardening before relying on the new fail-closed behavior. Do not claim the change is deployed merely because it exists in a Draft PR.

## Enroll the device and client

On supported signed-in desktops, the paired agent attempts to create its OS-vault identity automatically. The first browser or AI-client enrollment still requires **explicit owner approval on that device**: compare the short code in the local native dialog with the independently computed browser/client code. No manual full-fingerprint copying is needed for this automatic path, and a successful encrypted tool proof is required before a device pin is saved. Existing approved clients reconnect without another trust prompt; revocation and unexpected key changes fail closed. The private identity is held by macOS Keychain, Windows CurrentUser DPAPI or Linux Secret Service. An established identity, or a first start with `requireE2ee:true`/`REMCP_REQUIRE_E2EE=1`, waits for the owner to unlock the OS vault instead of repeatedly restarting or silently downgrading. An unexpected pairing change or invalid policy fails closed even when E2EE is otherwise optional. Missing or changed identities cannot be replaced without deliberate rotation.

The macOS Keychain wrapping key remains in the OS vault, with AES-GCM
ciphertext in an owner-private directory. The client checks a bounded,
non-symlink descriptor, exact metadata and pathname before decryption and
rechecks the snapshot after the Keychain lookup. Writes verify their staged
descriptor and the previous record before replacement. Removal checks the
ciphertext pathname before and after OS item deletion; a changed path is
preserved and cleanup reports failure. Detected changes fail closed. These
checks complement the owner-local mutation lock; they are not an atomic
compare-and-swap or compare-and-unlink against a noncooperating same-user
process, an OS sandbox, or a rollback counter. Keychain deletion is not
reversible. The v1 ciphertext format and Keychain account binding are retained.

Linux GNOME uses Zenity for the local prompt; if Zenity is absent, KDE Plasma can use KDialog. A headless Linux host or an owner session without either dialog cannot automatically approve a new browser: use the owner-private local CLI, with a working Secret Service, instead. macOS and Windows likewise require an interactive owner session for first approval; unattended trust grants are never allowed. The published v0.2.265 agent supports automatic OS-backed device identity and native browser comparison where the owner session provides an available dialog and vault.

### Owner-selected automatic browser approval

The local owner may explicitly replace the per-browser comparison dialog for
the owner's own browsers:

```sh
remcp e2ee auto-approve-on
remcp e2ee auto-approve-status
remcp e2ee auto-approve-off
```

This is a local setting in the owner's private agent config directory; the
hosted relay cannot enable it. When enabled, `read`, `desktop`, `files` and
`terminal` browser enrollments that arrive through the authenticated owner
device route are approved without the native comparison dialog while still
requiring an enabled device-local policy for files and terminal. The same HPKE device-key
binding and expected-device-key check still apply. AI `assistant` grants are
never auto-approved and keep the separate dialog. Revoking a browser records
its fingerprint in the local denial list, so auto-approve cannot silently
recreate that grant; `auto-approve-status` shows the denied fingerprints.

The trade-off is explicit: an attacker who already controls the owner's
browser session or the hosted relay can enroll a new browser key without an
out-of-band code comparison. The owner should enable this only on a device
where that risk is acceptable. E2EE, device pinning, revocation and native
Stop remain enforced. The setting defaults to off, and a malformed or
group-readable settings file fails closed.

### Device-local desktop-control policy

The owner can replace per-browser desktop comparison dialogs with a
device-selected desktop scope. This is the desktop analogue of the files
policy and never applies to AI `assistant` grants:

```sh
remcp e2ee desktop-allow [--view-only] [--no-clipboard] [--remember-browser]
remcp e2ee desktop-status
remcp e2ee desktop-off
```

`desktop-allow` prints the exact scope and requires typing `APPROVE`. The
default scope is screen viewing plus mouse, keyboard and clipboard. `--view-only`
grants no input RPC and no clipboard; `--no-clipboard` keeps input but refuses
clipboard reads and writes inside the authenticated control RPC. The browser and
hosted relay cannot choose or widen the scope. `--remember-browser` lets a
browser fingerprint that already received a visible grant be auto-approved on a
later enrollment without another dialog. `desktop-off` requires typing `DISABLE`, keeps the stored scope,
and leaves existing OS-vault grants in place; revoke each browser separately.

A first request from an unknown browser key needs ONE visible native Allow
showing the browser key and the device-selected scope, unless the owner
explicitly enabled auto-approve. This path does not
use a four-part comparison code. A fingerprint remembered by the policy
reconnects without a dialog, but only while the policy remains enabled and the
browser is still on the allowlist. The existing `auto-approve-on` setting still
removes the dialog, but with an enabled policy it can only grant the
device-selected scope and rechecks the policy and denial at vault write.
Revoking a browser removes it from both
private policies and records its fingerprint in the local denial list, so a
remembered or automatic path cannot recreate the grant. A malformed, linked or
group-readable policy fails closed; it never falls back to a wider dialog grant.
Without a configured policy, the existing per-browser comparison dialog and
full desktop scope are unchanged.

Scope is enforced at the encrypted device endpoint, not only in the browser
catalog. A view-only grant refuses `input_control:true` and the
`desktop_webrtc_control` RPC before any native input handler. A clipboard-less
grant refuses `kind:"clipboard"` inside that RPC. Screen offer, status,
heartbeat and Stop remain available. A live session still needs an explicit
browser Connect; Stop, the 45-second viewer lease and native process exit
remain authoritative. Changing the policy affects new enrollments only;
existing OS-vault grants keep their stored scope until the owner revokes and
re-approves that browser. This development policy does not change OS screen
permission, the optional native media worker installation, or the browser
application-delivery trust boundary.

For advanced manual enrollment or recovery, the paired owner may run `remcp e2ee init` and independently compare the full fingerprint. Re-pairing changes the key binding and requires explicit `remcp e2ee rotate` and fresh peer trust.

### Linux login keyring and autologin

On Linux the device identity lives in the owner's Secret Service login
keyring. GDM autologin has no account password to unlock that keyring
(`gkr-pam: no password is available for user`), so `secret-tool lookup` exits
1 with no output. That is **not** a missing identity. The agent probes the
item metadata with `secret-tool search --all`; the locked item reports
`Cannot get secret of a locked object`, so the agent keeps encrypted admission
closed, logs one owner-actionable message and retries with bounded backoff
instead of exiting into a systemd restart loop. `remcp e2ee status` reports
`vault:"locked"` and `files-status` reports `identityAvailable:false`;
existing peers and denials are unchanged.

Recovery is owner-local: unlock the login keyring once (sign in with the
account password, or unlock the keyring after autologin) and the waiting agent
reconnects automatically. There is deliberately no plaintext or `0600` file
identity fallback: it would remove the OS-vault at-rest protection for the
long-term HPKE key. Do not delete or re-create the keyring item, and do not run
`remcp e2ee rotate` as a workaround: rotation changes the device key and
requires fresh approval for every client. A denied browser stays denied until
the owner explicitly allows it; a locked vault never auto-approves anything.

On the computer hosting the AI MCP client:

```sh
remcp e2ee client-init
remcp e2ee client-pin --device <UUID> --public-key <DEVICE_PUBLIC_KEY> --fingerprint <DEVICE_FINGERPRINT>
```

Compare the client fingerprint independently, then approve that public key locally on the paired device:

```sh
remcp e2ee trust --public-key <CLIENT_PUBLIC_KEY> --fingerprint <CLIENT_FINGERPRINT> --mode read --tools get_system_info
```

The minimal enrollment above permits system information. A **read** grant must match three checks: ReMCP's fixed basic-status allowlist, the locally approved `--tools` scope, and the runtime's `readOnlyHint:true` annotation. On v0.2.265 the fixed read set covers `get_system_info` and `desktop_webrtc_status`. The browser checks an authenticated `get_system_info` response before showing verified encryption.

For device operations outside that fixed read set, such as file reading and terminal tools, a locally approved `--mode control` peer can be limited to the exact tool names the owner authorizes. [MCP tool annotations are behavior hints](https://modelcontextprotocol.io/specification/2026-07-28/server/tools). Authorization requires the owner's grant and the runtime's OS permissions. Older unscoped read grants fail closed and require local reapproval. `remcp e2ee peers` reports these legacy grants with `readToolsBlocked: true` and a local reapproval reminder without changing OS-vault trust.

Authorize the local client with `remcp e2ee client-login --device <UUID>`, then configure the AI application to launch `remcp mcp --device <UUID>` as its stdio MCP server. OAuth uses the canonical issuer `https://remcp.site`, PKCE, a loopback callback and the resource `https://mcp.remcp.site/mcp`. Tokens stay in the client's OS vault. The local bridge decrypts tool results **before handing them to the AI host**; this is not confidentiality against that authorized host.

The local bridge negotiates `x-remcp-encrypted-client: remcp-hpke-auth-p256-v1` with the resource server. That authenticated capability selects an opaque transport-only catalog. The local bridge decrypts the device catalog and returns actual device tools and structured results to the AI application. The header grants no additional authorization and is unavailable to the review scope. A generic hosted MCP connection does not gain endpoint encryption merely by connecting to an HTTPS subdomain.

## Experimental Linux file-read grant

The development candidate adds a separate owner-local `files-read` grant for listing,
reading, metadata, SHA-256 and binary reads. It does not expand existing read or control
grants. An independently verified client key, explicit file-tool allowlist and one
canonical absolute non-root Linux directory are required. The running local runtime
must report exactly that single configured `allowedRoots` entry, no configuration
error and unrestricted mode disabled. Local approval binds the actual canonical
existing directory identity (device/inode/birth time). Symlink roots and replaced
directories fail closed, including cached response pulls. The runtime must attest
the actual opened root descriptor; reapproval alone cannot authorize an old
anchor. Each local approval has a distinct revision, and the encrypted client
proof binds that revision to the runtime generation. A missing or changed
policy denies access.
A runtime replacement or changed grant denies retrieval of remaining cached response
chunks. The existing runtime performs descriptor-bound file access; the grant does not
replace OS permissions or provide a new OS sandbox.

This is a development-only pilot contract, not evidence of production availability.
The Review51 Files pilot uses a separate nonexportable browser key for files-read,
isolated from the normal desktop key. Files selects encrypted access automatically
when the device advertises support; otherwise standard TLS browsing opens with
a visible transport label. Switching to TLS from encrypted access requires a
user action; losing encrypted capability does not downgrade the active view.
The account/device-scoped encrypted intent survives reloads in the current browser
tab when session storage is available; it is not proof or a device grant.

The owner first creates a device-local files policy on the paired Linux or
macOS computer (Windows x64 uses the separate NTFS policy described below):

```sh
remcp e2ee files-allow --root <CANONICAL_DIRECTORY> [--mode files-read-isolated|files-read] [--remember-browser]
```

This prints the exact root, mode and five read-only tools and requires typing
APPROVE. `files-read-isolated` is the default; `files-read` must be chosen
explicitly. `remcp e2ee files-status` shows the root, mode, allowlist count and
denial count. `remcp e2ee files-off` requires typing DISABLE and leaves existing
OS-vault grants intact; revoke each browser separately.

The browser requests the `files` permission with its dedicated key. The first
request for an unknown key always shows ONE native Allow dialog on the device
with the browser fingerprint, exact device-selected root, mode and the five
read-only tools. The relay and browser cannot choose the root, mode or scope.
A browser fingerprint remembered by the local policy reconnects without another
dialog; the policy must also enable `--remember-browser`. If the policy is
disabled, the root identity changed, or the fingerprint was revoked, the device
refuses. Revoking a browser removes it from the files allowlist and keeps its
denial record.

After approval, the agent returns the approved `{mode,root,tools}` only inside
authenticated HPKE. The browser validates the exact root, mode and five tools,
then pins the device fingerprint only after a successful HPKE catalog/listing
proof. The browser verifies the authenticated scope and runtime generation on
every request and rejects a replacement runtime, different boot epoch or account.
Root selection by the browser, arbitrary filesystem root discovery, writes,
terminal access and multi-root are not supplied. macOS uses the isolated
read-only worker only; legacy `files-read` remains Linux-only, and Windows x64
automatic enrollment requires the dedicated NTFS provider and its own policy.
The preview is limited to 128 KiB UTF-8;
verified downloads are bounded to 8 MiB to leave room for the agent response
cache. Larger streaming transfers require a separate resource-lifecycle contract.
By default the restored local fingerprint is not a live proof and does not send any file requests. After an explicit successful directory verification in the Files workspace, the owner can opt in to reconnect while that panel remains open. AI Workspace still requires an explicit verification. Reconnection waits until the tab is visible and the browser checks the same existing file-specific key and saved device pin, then gets a fresh encrypted listing of the exact approved root. It never writes a new pin, authorizes a folder or stores the selected root across reloads. Changing scope or editing the root, cancellation and rejected verification disarm the opt-in. A failed operation never falls back to TLS. The legacy cabinet remains TLS-only
for files.

### Dedicated Linux worker candidate

The new owner-local `files-read-isolated` grant is a separate mode supported
on Linux and macOS. It does not upgrade existing `files-read` grants or change
God mode, allowedRoots, or the main runtime. The default Files UI creates this
scope with `remcp e2ee files-allow`; the explicit trust command below remains
the advanced manual recovery path. The device owner independently verifies the browser
fingerprint and explicitly approves one canonical directory:

```sh
remcp e2ee trust --mode files-read-isolated --root <APPROVED_DIRECTORY> --public-key <BROWSER_PUBLIC_KEY> --fingerprint <BROWSER_FINGERPRINT> --tools list_directory,read_file,read_binary,get_file_info,hash_file
```

Only after authenticated HPKE catalog negotiation can the paired agent start
a private stdio worker for that grant. It uses the exact matching installed
runtime version, a separate owner-private configuration, a bounded environment
without inherited runtime overrides, and a distinct read-only MCP catalog.
The internal attestation tool is not exposed to the browser. The agent checks
the actual opened root descriptor and local grant revision before use.
The new mode is refused by older agents; it never falls back to the main runtime.
No runtime write tools are registered. At most four workers are retained per
agent; idle, revoked, replaced or shutdown workers are retired. Each isolated
read response has a 3 MiB plaintext envelope limit; binary chunks remain at most
256 KiB. The existing aggregate 32 MiB retained/reserved budget and native Stop
headroom are unchanged. Oversized responses fail inside encryption. For authenticated isolated Linux clients that explicitly bind the file root, a successful encrypted response includes a one-time result release token. After full decryption and scope verification, the client acknowledges it using HPKE on the same peer/session/call. The agent releases only that cached ciphertext, preserves the execution tombstone and rechecks the grant and runtime. Old clients retain TTL-based caching; older agents do not advertise the token. No buffer limit is increased. A fresh
encrypted directory verification is required when the worker generation changes.
This is application-level isolation under the existing OS user, not an OS
sandbox or protection against a compromised local owner account.
The isolated worker advertises typed directory formats in its authenticated
tool catalog. Compatible browsers request snapshot-bound one-level pages of
15 entries. Each cursor commits to the exact path, live directory descriptor
identity, sorted bounded inventory, and page offset. The worker rescans up to
4096 entries, rejects a changed snapshot or aliased/replaced directory, and
reports incomplete scans or omitted ambiguous names. The browser independently
validates each page, cursor, count, entry kind and path. Symbolic links and
special entries cannot be opened through the interactive list. Isolated file
reads and metadata refuse regular files whose opened descriptor has a link
count other than one; reads recheck it before returning. Directory listings
mark such entries blocked without reporting their size. This conservative
restriction may also exclude legitimate deduplicated files within the root.
It does not change ordinary TLS or legacy confined runtime permissions.
The isolated worker enforces an 8 MiB per-file content and hashing limit before
reading, even for direct MCP clients; metadata still reports size. Only SHA-256
and binary chunks up to 256 KiB are accepted.
The legacy
typed format remains bounded to 256 displayable entries, 1024 scanned entries
and 96 KiB of JSON. The isolated text-only format shares these scan bounds and excludes ambiguous names. Older agents retain their original listing; a
malformed advertised typed schema fails closed instead of downgrading.
For the typed worker, the browser also verifies the exact absolute file path
in metadata, SHA-256 replies and each binary chunk; it rejects path aliases.
No unverified typed reply falls back to standard TLS or legacy parsing.
The browser may retain the last verified listing while reading a selected file;
it disables navigation while busy and clears the listing and file contents on
failure, cancellation, account/device changes or connection invalidation.
Each isolated Linux content, metadata and listing operation verifies the
opened root and target descriptors against their exact current paths, inode
identity, nanosecond metadata snapshots and kernel mount IDs. On macOS the
worker uses real directory handles with canonical path, inode and `st_dev`
filesystem checks; `/System`, `/Library`, `/private/etc`, `/private/var/db`
and `/private/var/root` are excluded roots. A detected
root/target replacement, moved directory, or nested mount fails closed.
Literal dot-prefixed names remain valid, but parent traversal is denied.
This is application-level revalidation, not an atomic filesystem snapshot,
OS sandbox, or defense against privileged mount changes or an undetected
rename-and-restore between checks. Unsupported procfs identity checks fail
closed; no ordinary runtime fallback is permitted.

Linux file path validation rejects control and bidirectional formatting
characters, invalid Unicode surrogate code points, replacement characters,
and names exceeding 255 UTF-8 bytes (4096 bytes for a full path).
Ordinary Unicode names and literal POSIX backslashes remain unchanged; the
agent, isolated runtime and browser refuse ambiguous paths rather than
normalizing them to another file. Previously approved ambiguous paths require
a new, unambiguous owner-approved directory. TLS is not an automatic fallback.
The isolated grant does not authorize Windows paths, writes or multi-root
enrollment. macOS automatic file-root enrollment uses the same local policy;
Windows x64 uses the dedicated NTFS policy below.

### Windows x64 separate file-read candidate

The local ACL verifier uses a fresh 128-bit request ID for each bounded
request. The PowerShell worker returns the same ID with its decision;
late, unsolicited, malformed or mismatched responses terminate the worker.
A denial never caches or upgrades authority. Native Windows validation of
this transport is required in addition to the portable regression.

The private owner-manual lifecycle workflow includes a separate Windows
encrypted-file QA job. It uses disposable canonical temp profiles and
isolated npm prefixes, runs the actual ACL fixture and an 8 MiB native
agent/loopback relay transfer, and requires exact successful receipts plus
a zero exit code. This is native fixture evidence, not hosted production
consent or release authorization. PR-only Linux coverage does not count
as native Windows success.


The Windows candidate uses a separate nonexportable browser identity, a
dedicated source-only NTFS reader, and two local owner authorization stores.
It does not reuse the Linux/macOS grant or expose native file tools to ordinary
runtime or general HPKE control peers. Automatic enrollment uses a
device-local policy with one visible native Allow for the first browser key
and remembered browsers for later approvals:

```powershell
remcp e2ee files-allow --root '<APPROVED_DIRECTORY>' --remember-browser
remcp e2ee files-status
remcp e2ee files-off
```

The policy accepts only a supported canonical absolute NTFS directory (not a
drive root, UNC share, junction or alias). Advanced manual approval remains
available in an interactive PowerShell on the paired Windows computer:

```powershell
remcp e2ee windows-files-trust --root '<APPROVED_DIRECTORY>' --public-key '<BROWSER_PUBLIC_KEY>' --fingerprint '<BROWSER_FINGERPRINT>'
```

Independently confirm the full browser fingerprint and explicitly approve.
The browser's command is display-only, not remote enrollment. Automatic
enrollment creates the same coordinated DPAPI/NTFS grant; the agent opens it
lazily without a restart. Grants expire within 24 hours. Locally revoke with
`remcp e2ee windows-files-revoke`. The two-store DPAPI/HKCU design blocks
the anchor before coordinated mutation and rejects restored ciphertext
without a matching anchor. Administrators, SYSTEM and the OS owner are
trusted; it is not protection against full-profile or administrator rollback.
The candidate refuses foreign filesystem access rules and foreign registry
mutation rules on the approved storage namespace. ACL checks run at
admission, grant mutation and fresh anchor reads; failures are fail-closed.
A bounded local PowerShell worker rechecks ACLs and the anchor for every read
without caching authorization or restarting PowerShell for each packet.
It does not change Windows ACLs automatically. If storage ACLs or locks are
unsafe, local repair and explicit reapproval may be required.
The reader limits file content to 8 MiB and binary chunks to 256 KiB,
validates root identity and file digest, and rejects unsupported path names
and reparse points. It does not implement Windows writes or remote terminal
control through the file provider. Windows ARM64 file-read providers remain
absent.
The native loopback and browser fixture tests are not hosted production
session evidence; publication, independent review, real owner acceptance
and latency under sustained maximum-size transfers remain separate gates.

## Encrypted terminal policy

The browser Terminal tab and the Control command center execute commands through
an authenticated HPKE terminal session instead of the plaintext terminal API.
The browser uses a dedicated nonexportable `terminal` identity, isolated from
desktop and files keys. The paired device must first enable its local policy:

```sh
remcp e2ee terminal-allow [--remember-browser]
remcp e2ee terminal-status
remcp e2ee terminal-off
```

`terminal-allow` prints the fixed scope and requires typing `APPROVE`. The
device, never the browser or relay, selects the five encrypted terminal tools:
`get_runtime_info`, `start_process`, `read_process_output`,
`interact_with_process` and `force_terminate`. A first request from an unknown
browser key shows ONE visible native Allow with the browser key and that fixed
scope. Remembered browsers reconnect without another dialog while the policy
stays enabled and the fingerprint is not denied. `terminal-off` requires typing
`DISABLE` and leaves existing OS-vault grants in place; revoke each browser
separately.

Every terminal grant is a distinct exact-tool peer record, so desktop and
file grants can never call terminal tools and a terminal grant cannot call
desktop, files or arbitrary runtime tools. The agent rechecks the local
terminal policy, exact tool scope and revocation before persisting automatic or
visible approvals. Commands run as the local owner OS user with the runtime's
normal command guardrails, not an OS sandbox or interactive PTY; Stop remains
explicit and confirmed, and output monitoring is bounded. The UI never falls
back to TLS: if the policy is disabled, the browser key is revoked, the
encrypted catalog verification fails or the connection drops, commands are
unavailable until the owner reconnects an encrypted session.

## Browser enrollment and desktop

Open the device's encryption settings in the authenticated workspace. The browser creates a nonexportable ECDH key in IndexedDB, isolated by account and device. Select the required permission and click **Connect securely**. Compare the short authorization code with the native dialog on the paired computer, then explicitly allow it there. The browser pins the device key only after authenticating an encrypted device response, not on an untrusted relay acknowledgment. The same trusted browser reconnects automatically; changing the device key requires a fresh local approval. After a failed verification, the workspace preserves the saved pin, offers an encrypted-only retry and retries automatically when the browser returns online. A network recovery or matching workspace device-refresh event arriving during a pending verification is coalesced into one fresh pinned verification after that attempt finishes, only if still needed for the same account and device. This never submits another enrollment request or expands an existing grant. A new approval remains a separate, explicit recovery action. Cancelling an in-progress request sends a separate owner-authenticated cancellation to the agent: it closes the pending local prompt, invalidates that request nonce, and aborts any unfinished browser pin transaction. On the device, cancellation also aborts a locally approved request **while it is still waiting for the OS-vault lock or key validation**; the grant write rechecks the cancellation/expiry immediately before committing. Once the OS-vault write has begun it cannot be rolled back safely, and cancellation returns `cancelled:false` all the way through the hosted HTTP/MCP relay instead of being disguised as a transport error. This remains true if the OS-vault API loses its write acknowledgement: the device cannot assume the peer was not saved. The response never grants remote revocation authority. If the device already saved a grant before cancellation, the agent also returns `cancelled:false` during the enrollment validity window; **Cancel does not revoke that grant**. Use the device-local E2EE peer revocation action. Browser private keys remain local. Revoking local browser storage removes that browser identity; revoke its grant on the device too.

The browser crypto endpoint depends on the integrity of the application JavaScript delivered to it. The local stdio client offers an independently installed endpoint. Encryption does not hide device membership, traffic timing, packet sizes or the outer transport operation from the service.

For native screen capture, install the optional source-only worker with `remcp desktop install --python <absolute path to trusted Python 3.11–3.14>`. Dependencies install into an owner-private virtual environment using the package's pinned wheel hashes. macOS Screen Recording, the Windows interactive desktop and Linux Wayland portal consent remain required. X11 uses the logged-in owner's local display and private Xauthority file; remote displays and XWayland overrides are refused. Installation does not start capture. `remcp desktop status` reports availability; `remcp desktop off` disables media.

Screen preview selects encrypted control for the owner. A standard connection requires its own explicit confirmation scoped to the current account and device. Opening the page or navigating to a standard deep link grants neither the standard transport nor capture. Starting any control session still requires separate owner consent. SDP and input commands travel through HPKE. Native WebRTC uses DTLS-SRTP; TURN relays media packets. Standard/view-only ICE allocation uses authenticated HTTPS. An encrypted desktop that advertises sealed ICE requests short-lived TURN credentials inside HPKE; the paired device allocates them with its own bearer token, so the relay can neither read nor substitute the browser's ICE servers. Control requires the same active native session and increasing sequence numbers. The peer-binding candidate also requires the same authenticated HPKE client fingerprint for native control and heartbeat; ordinary TLS requests and another enrolled peer cannot take over that session. An independently authorized Stop remains available for recovery. This candidate requires the updated agent and a runtime explicitly negotiating the `remcp/native-control-peer` capability at version 1. Unknown or absent capability fails closed before encrypted offer, control or heartbeat dispatch, including before TURN allocation. A hosted input-enabled offer with private ICE but no authenticated peer is refused by the updated runtime. Authorized recovery Stop and ordinary local stdio remain available. Older installations are not evidence of this safeguard. Stop closes the media worker, waits for its process exit and queued input completion, and rejects subsequent input. Clipboard reads preserve exact text and reject values exceeding the bounded transfer limit.

## Live media audit and limits

A source audit of this revision confirms the following, and no more:

- **Signaling and input:** the browser's offer, answer SDP, ICE metadata, control
  input and heartbeat travel as opaque HPKE tool payloads from the enrolled
  browser key to the device key. The relay sees ciphertext, routing and packet
  sizes.
- **DTLS-SRTP fingerprint binding:** the SDP direction, media protocol and
  DTLS certificate fingerprint are authenticated with the SDP inside the
  HPKE envelope bound to the pinned browser/device keys, call and session.
  Both browser and native worker require a single unambiguous well-formed
  SHA-256 fingerprint value; missing, malformed, unsupported or conflicting
  fingerprint attributes and non-DTLS-SRTP `RTP/AVP` media fail closed before
  negotiation or native capture. A relay or another enrolled peer cannot
  alter or substitute the sealed SDP/fingerprint; recovery Stop remains
  available.
- **Media transport:** WebRTC video is protected by DTLS-SRTP between the
  browser and the device worker. A TURN server relays media packets and learns
  peer IP addresses and traffic volume, but receives ciphertext. TURN
  credentials are issued over authenticated HTTPS to the paired device and are
  scoped to a reserved session. For encrypted desktop, the browser receives the
  device-validated ICE configuration only inside the HPKE response; an older
  device without that capability keeps the HTTPS allocation path.
- **Peer binding:** an input-enabled hosted offer requires the authenticated
  `remcp/native-control-peer` capability plus the same HPKE client fingerprint
  on control and heartbeat. A TLS-only or different enrolled peer cannot take
  over that session. Stop remains available for recovery.
- **Pinning:** the browser saves the device fingerprint only after an
  authenticated encrypted round trip. A changed device key, changed browser key
  or account/device mismatch fails closed and requires fresh local approval.
  The runtime boot epoch changes on restart; stale packets fail.
- **Revocation during a live session:** every control, heartbeat and offer is
  re-authenticated against the current OS-vault peer. Revoking the key stops
  lease renewal; the native viewer lease expires after at most 45 seconds and
  the worker is shut down. Revoking through `remcp e2ee revoke` also reloads a
  managed agent. The browser observes a failed heartbeat and attempts Stop.
  Revocation cannot undo an input event or frame already delivered.
- **No session ratchet:** each HPKE message uses a fresh sender encapsulation
  and nonce, but the recipient long-term key is not ratcheted. There is no
  recipient-compromise forward secrecy, no post-quantum protection and no
  claim that a compromised browser or native endpoint is contained. The
  browser application JavaScript remains trusted.
- **No device-side per-session Start dialog:** the explicit browser Connect and
  the device-local grant are the consent boundary. Adding a second native
  dialog per session would reduce convenience without changing the authority
  an already-approved browser key holds.

## Strict policy and revocation

`remcp e2ee require` persists `requireE2ee:true` in owner-private configuration and reloads the managed agent. `REMCP_REQUIRE_E2EE=1` also requires encryption. On strict first boot, the owner OS vault identity is initialized automatically once the vault is accessible; this is **not** permission to trust any client. Existing identities are never automatically replaced. Strict startup accepts only authenticated encrypted calls from locally pinned peers and rejects ordinary plaintext tool dispatch. `remcp e2ee off` clears the persisted requirement but cannot override the environment requirement.

Trust, revocation and identity rotation use an owner-private cross-process OS-vault write lock. Simultaneous local operations are serialized so a stale grant cannot restore a revoked key. If another owner process holds the lock beyond the bounded wait, the change fails closed; ReMCP never steals an unknown lock from a potentially active process. After an interrupted operation, inspect active ReMCP processes and the owner-private `.e2ee-vault-write.lock` directory before any manual recovery. No private keys are stored in this lock directory.

The agent rechecks pairing and policy before requests, outbound responses and heartbeat/reconnect. Invalid configuration or changed pairing closes admission. A permanent account/device revocation stops the runtime. A new plaintext request that strict policy refuses receives a constant, non-sensitive error on the same authenticated session and never reaches the runtime; it does not terminate the WebSocket, so valid encrypted calls are not interrupted. A policy that tightens while an already admitted plaintext call is in flight still suppresses that result and closes the TLS-only session. `remcp e2ee peers` lists grants and `remcp e2ee revoke --fingerprint <CLIENT_FINGERPRINT>` removes a peer and reloads the agent. Revocation cannot undo side effects already performed or retract plaintext already delivered to the authorized endpoint.

`remcp e2ee status` reports **local configuration**, not proof that the current tool call is encrypted. If it reports `identityConfigured:false` and `available:false`, the client/device identity was not activated; automatic setup needs a complete pairing and an accessible owner OS vault. On headless Linux without an unlocked Secret Service there is no secure unattended plaintext-file fallback. Avoid requiring E2EE on such an agent until it has an available identity, approved client and verified encrypted tool round trip. In the current CLI, `liveSessionVerified:false` is returned even when a usable key is present; `transport:remcp-hpke-auth-p256-v1` means the device identity is available, **not** that every open session uses HPKE. Similarly, `required:false` allows legacy TLS-only tool dispatch. Do not treat `available:true` as E2EE verification.

To verify a particular browser session, independently pin both fingerprints, grant the browser locally, and use **Verify encrypted connection** to complete a real authenticated encrypted request. For a local AI client, require a successful encrypted `remcp mcp --device <UUID>` tool round trip with the pinned device; an HTTPS success or fetched public key alone is insufficient. Verify behavior again after rotation, re-pairing or changes to the client/agent. Only enable `remcp e2ee require` after all necessary clients have passed this test: it can disconnect existing TLS-only clients.

Losing the OS-vault key requires explicit rotation and re-enrollment; do not copy private identities between accounts or re-pairings.

### Owner-local E2EE pressure diagnostics

On a running Linux or macOS agent with the private owner-local approval socket available, run `remcp e2ee pressure`. The JSON snapshot contains only numeric counters: pending uploads, cached results, executed-call entries, retained buffered bytes, the buffer limit, and a cumulative count of rejected packet-handler calls for the current agent process. Expired entries are swept before sampling. Buffered bytes describe retained upload, active request and result accounting, not total process heap or RSS. The rejection counter excludes ordinary encrypted tool-error results; it resets when the agent process restarts. No keys, peer/session IDs, payloads, or per-call timing are returned. For local monitoring, use remcp e2ee pressure --prometheus to emit the same fixed, label-free gauges and counter in Prometheus text format. Nothing is uploaded to the hosted relay or exposed via a network metrics endpoint. Windows retains the existing fail-closed local approval transport policy: this CLI diagnostic is unavailable there until a verified owner-only IPC transport is implemented. Unavailable or stopped local sockets fail rather than reporting a misleading zero.


## Cryptographic limitations and assurance claims

- **No recipient-compromise forward secrecy:** RFC 9180 Section 9.7.4 explicitly states that HPKE does not protect historical ciphertexts if the recipient's long-term private key is later compromised. The per-message ephemeral sender encapsulation, random packet nonce and replay checks do not change this. A future, separately reviewed session-ratchet/ephemeral recipient-key design would be necessary for that threat model.
- **Security-strength ceiling:** AES-256-GCM uses a 256-bit symmetric key, but P-256 key establishment provides roughly **128 bits of classical security** (NIST SP 800-186 and SP 800-57). Do not advertise the whole E2EE protocol as 256-bit strength solely because AES-256 is used.
- **No post-quantum security claim:** the deployed P-256 public-key exchange is classical. NIST [FIPS 203 (ML-KEM)](https://csrc.nist.gov/pubs/fips/203/final) is a separate post-quantum standard; adopting a versioned, reviewed hybrid protocol remains future work.
- **No FIPS 140-3 validation or external certification claim:** using AES-256-GCM or a published standard does not prove that a particular packaged cryptographic module is validated. This audit is not a cryptographic certification or penetration test.
- **Browser and relay trust differ:** HPKE prevents the relay from decrypting enrolled tool payloads; the authenticated browser origin can still run JavaScript on the client's behalf and handle decrypted results. Independent local stdio clients have a different application-delivery trust boundary.

## Verification

Focused tests cover HPKE authentication, wrong pins, replay, metadata tampering, chunks, once-only execution, read grants, pairing binding, native vault persistence, policy tightening, relay ownership, OAuth client negotiation and the stdio bridge. Native media and actual browser tests additionally exercise decoded frames, clipboard restoration, consent and Stop. Report per-device native and WAN evidence separately; an offline device or a local ICE-only test is not evidence of cross-platform WAN success.


### AI client native comparison (0.2.272 candidate)

New AI bridge enrollment requires a native comparison window on the local
client and scoped approval on the paired device. Compare the same code on
both screens. The relay response alone cannot authorize a pin. The client
requires an authenticated encrypted read-only `get_system_info` result and
explicit local confirmation within the bounded enrollment deadline.

The encrypted client vault first stores a non-trusted recovery candidate,
then a local-comparison receipt bound to that exact nonce, endpoint and key,
then the trusted pin. After interruption, recovery additionally requires
fresh encrypted proof for the same key. Older pending records without the
receipt cannot automatically become trusted. Revoke any committed grant on
the paired device, wait for pending expiry, deliberately forget and re-enroll.
A declined or unavailable dialog never grants a new client pin. Cancellation
is attempted, but an ambiguous cancellation cannot establish remote revocation;
retain the recovery record. Saved trusted pins continue to work unchanged.
No plaintext fallback is allowed. Native dialog tests using subprocess
fixtures are not evidence of real OS consent or WAN capture termination.
