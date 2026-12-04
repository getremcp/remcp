# Code signing policy — ReMCP

**Status: proposed, not active.** ReMCP Windows native helper DLLs in the
current public release are **not Authenticode-signed**. No SignPath Foundation
approval, approved publisher certificate, signing service, independent
release approver or signed release is claimed here.

This policy applies only to the **ReMCP client and runtime** and their native
Windows components. It does not cover a separate desktop maintenance product,
the private development backend or third-party binaries.

## Signing service and publisher

The project is assessing [SignPath Foundation](https://signpath.org/terms)
for free signing of eligible open-source releases. SignPath has **not**
accepted ReMCP. Only **after** written service approval and successful
verification of a specific signed release may the corresponding download
page state: "Free code signing provided by SignPath.io, certificate by
SignPath Foundation". Until then this is a candidate service, not a promise
of signatures or a trust badge.

If the project is ineligible, a verified legal publisher may instead use a
publicly trusted CA-issued OV certificate or, where eligible, Microsoft's
Azure Artifact Signing Public Trust. Self-signed and test certificates
must never be described as trusted production signatures.

## Source, ownership and review

- **Development source of truth:** private `antonbaider/remcp-full`.
  Changes require tests and protected CI at their exact Git commit.
- **Public released source and build scripts:** release-only
  [`antonbaider/remcp`](https://github.com/antonbaider/remcp).
  The public source includes C# inputs, pin manifests and the manual,
  unsigned reproducibility QA workflow. Private backend code, secrets and
  unpublished worktrees must never be projected into a public release.
- **Authors / maintainers:** people with write access to the development
  repository, as governed by the repository maintainers.
- **Reviewers:** an authorized person other than the change's author must
  independently review the source, dependencies, native build scripts,
  public projection and security-sensitive permissions. Unreviewed changes
  block promotion.
- **Signing approvers:** designated maintainers authorized by the project
  owner to approve each *specific* release signing request, separately from
  its author. Approval for a previous release cannot be reused.
- **Authentication:** maintainers, reviewers and signing approvers must
  use multi-factor authentication on GitHub and on any signing service.
  Identity, role assignment and MFA are **acceptance checks**, not
  capabilities asserted as already verified by this document.

At present the project has **not published a validated roster of distinct
reviewers and signing approvers**. Consequently this policy does not claim
that the SignPath separation-of-duties requirements are satisfied.

## Build and signature gates

1. Review the exact source commit and the public projection, including
   release build scripts and workflow definitions. Pin and independently
   verify downloaded Microsoft SDK and reference assembly digests.
2. Build exactly ten ReMCP native DLLs from the reviewed public C# source
   in an isolated Windows environment. The public manual QA workflow
   provides *pre-sign* SHA-256 evidence, not release artifacts.
3. Approve a per-release signing request with the exact source commit,
   package version, all ten pre-sign hashes, reviewed signer identity
   and separate approver identity. Refuse signing of unreviewed or
   third-party binaries.
4. Sign **copies** in a protected signing environment with an authorized
   public-trust identity and trusted timestamp. The signing service must
   verify that outputs originate from the reviewed source/build process.
5. Record both pre-sign and signed SHA-256 values, signer certificate,
   timestamp and signing-service run identity. On Windows, require real
   OS Authenticode validation and all ten expected final binaries.
6. Run Windows native functionality, installation/update/rollback and
   antivirus compatibility tests against **the exact signed hashes**.
   Independently review all gate evidence before publishing npm, GitHub
   release assets or changing production.

Any missing signature, mismatched hash, unapproved reviewer/signer,
failed antivirus acceptance, or inability to reproduce the release
must block production signing/publishing. An unsigned JSON QA report,
a catalog signature, or a trusted SHA-256 alone is **not** a signed release.

## Privacy, device control and system changes

ReMCP is a remote-computer control system. When a device owner/admin
connects it to an AI agent, its documented tools can read local files,
capture screens, run commands and control a desktop. This requires
explicit ownership/administrative authority and application permissions.
Review data transfer and connected services before enabling a device.

- [Privacy policy](https://remcp.site/privacy) — data transfers, service
  providers, retention and user rights
- [Security and vulnerability reporting](https://remcp.site/security)
- [Install and uninstallation documentation](https://remcp.site/docs)
- `remcp uninstall` removes the user service;
  `remcp uninstall --purge` additionally removes global packages,
  as documented in the public README.

Do not change OS protections, antivirus settings, browser permissions,
password stores or persistent system configuration as a side effect
of the build/signing process. Any requested system change during
installation or use must be disclosed and authorized by its operator.

**Important eligibility caveat:** SignPath Foundation excludes software
designed to scan/exploit vulnerabilities or circumvent runtime security
protections. ReMCP's remote shell, desktop control and permissions must
be explicitly assessed by SignPath; this policy cannot grant an exemption.

## Release status and references

The latest approved signed-release evidence, if any, must be attached to
the public release page with exact immutable tag and artifact checksums.
**There is no approved signed Windows DLL release under this policy yet.**

- [Windows native build QA and source-to-binary evidence](docs/WINDOWS_NATIVE_BUILD.md)
- [SignPath Foundation conditions](https://signpath.org/terms)
- [Microsoft Authenticode and SignTool](https://learn.microsoft.com/en-us/windows/win32/seccrypto/signtool)

This document defines proposed controls. It is not a certificate, external
assessment, SignPath approval, or evidence that any particular role,
identity or release has already met these controls.
