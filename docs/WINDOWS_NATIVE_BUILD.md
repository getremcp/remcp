# ReMCP Windows native C# build from public source

This document accompanies the MIT-licensed, release-only ReMCP public repository.
It is a **reproducible unsigned QA procedure**, NOT an authorization to publish,
install or distribute a new signed release. Production signing and trusted
timestamping are separate mandatory gates.

## ReMCP-only source inputs (no private backend)

All ten native C# source files and their current precompiled binary manifests
are in the public client/runtime packages:

- packages/client/src/cli/native/windows — owned-job.cs and owned-job.dll
- packages/runtime/src/native/windows — nine reviewed C# helpers and DLLs

The following public, security-reviewed scripts verify those source/manifests,
official build inputs and produce **only isolated QA** DLLs:

- scripts/windows-native-rebuild-evidence.mjs
- scripts/windows-roslyn-deterministic-qa.mjs
- scripts/compliance/windows-sdk-tree.mjs
- scripts/compliance/windows-native-unsigned-candidate.mjs

Pinned Microsoft dependencies and all reviewed archive/reference hashes:

- docs/compliance/remcp-windows-roslyn-sdk-pin-20261113.json
- docs/compliance/remcp-windows-net48-reference-pin-20261113.json

These are official vendor archive hashes and **do not contain private Windows
host data, credentials, release signing keys or source from remcp-full backend**.

## Reproducible native QA on Windows

Requirements: an isolated Windows x64 QA host with Node.js installed, the
official Microsoft .NET SDK 10.0.404 Windows x64 ZIP and the official
Microsoft.NETFramework.ReferenceAssemblies.net48 1.0.3 NuGet package.
The scripts check the entire SDK ZIP SHA-512, the extracted 5,578-file SDK
tree SHA-256, the reference archive SHA-512, all six extracted reference
assembly SHA-256 values, the ten C# inputs and installed package manifests.
No global SDK install is required.

Microsoft SDK archive:
https://builds.dotnet.microsoft.com/dotnet/Sdk/10.0.404/dotnet-sdk-10.0.404-win-x64.zip

Microsoft reference NuGet archive:
https://api.nuget.org/v3-flatcontainer/microsoft.netframework.referenceassemblies.net48/1.0.3/microsoft.netframework.referenceassemblies.net48.1.0.3.nupkg

1. Check out the **immutable approved public release tag**, never a private
   development tree. Download both official archives to your own QA directory.
2. Extract the NuGet archive into a new QA references directory using the
   Windows system tar.exe. Do **not** extract the SDK ZIP yourself in strict
   mode: the script will extract it into its own fresh staging directory and
   attest every file.
3. From this public repository root, run the following in PowerShell, with
   your own isolated paths:

    $version = (Get-Content package.json -Raw | ConvertFrom-Json).version
    node scripts/windows-roslyn-deterministic-qa.mjs `
      --sdk-archive C:\QA\dotnet-sdk-10.0.404-win-x64.zip `
      --ref-root C:\QA\net48-reference `
      --ref-archive C:\QA\microsoft.netframework.referenceassemblies.net48.1.0.3.nupkg `
      --client-root (Join-Path $PWD 'packages/client') `
      --runtime-root (Join-Path $PWD 'packages/runtime') `
      --version $version --require-sdk-closure --require-portable-refs `
      --require-repeatable

The output is a JSON QA report with each per-helper pre-sign SHA-256 and
flags including releaseAuthorized:false and signatureVerified:false.
The tool uses a unique temporary directory and deletes its own temporary
compiler output; it never overwrites installed DLLs or manifests.

To retain an **unsigned and non-installable** QA candidate, append
the --unsigned-candidate-dir option with a completely new absolute directory
named remcp-unsigned-candidate-<your-unique-slug>. Existing outputs,
unreviewed helper identities, symlinks, hash drift or mismatched pins
are refused. This candidate cannot be directly published or installed.

## Public, inspectable GitHub Actions QA

After this source is independently reviewed and promoted to the **public release-only main**,
maintainers can manually run `.github/workflows/windows-native-qa.yml`
(**Actions → Windows native reproducibility (unsigned QA) → Run workflow**).
The workflow is restricted to public `main`, has read-only repository permissions,
uses a public GitHub-hosted Windows runner, pinned GitHub action commits,
and downloads the two official Microsoft archives only after checking expected
URLs. It verifies exact SHA-512 and file sizes, extracts references, hashes
the entire SDK tree and independently compiles all ten C# DLLs twice.

It records the exact Git commit, pre-sign helper SHA-256 digests and the report
SHA-256 in the public Actions step summary, and retains only an unsigned JSON
report for 14 days. It **does not upload executable binaries**, does not sign,
publish packages, change installed files or deploy. This is an independently
observable QA run, **not SignPath approval, production build authorization,
an artifact-signing service, a release gate, or a substitute for reviewed
Windows AV/native compatibility**. Because the public repository is
release-only, the workflow cannot be run there until reviewed release promotion.

## Trusted production signing is not part of QA

Read the public [Code signing policy](../CODE_SIGNING_POLICY.md) before considering a signing request. It is currently a proposed, unsigned policy; SignPath has not approved ReMCP.

Real Windows Authenticode, a verified publisher signing identity, independent
review of exact C# source, provenance and approved signing infrastructure
are required before generating any publicly trusted DLL. A signing service
must sign copies of these verified exact candidates, then record *both*
pre-sign and final signed hashes with a trusted timestamp and signed manifest.
The Windows OS signature verifier must validate the final binary.
Do not substitute fake thumbprints, catalog-only signatures, unsigned
source/package hash checks or a self-signed test certificate.

A possible **free** path is [SignPath Foundation](https://signpath.org/terms).
Eligibility is discretionary: SignPath requires public source and public
build scripts, an OSI license, verifiable build origin, code reviews,
per-release signing approval, clear privacy/system-change notices, and
excludes certain security-scanning and hacking-tool categories. This
projection does NOT assert that ReMCP has been accepted or qualifies.
In particular, an administrator must review its remote-device capabilities
against the SignPath terms and the public release branch review policy.
Private remcp-full backend code must never be exported as a workaround.

For an approved eligible **organization in the EU**, Microsoft
[Azure Artifact Signing](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options)
may also be used. Individual publisher eligibility is limited by region.
An appropriately verified CA-issued code signing certificate is another
option. All require actual signing, not just this build recipe.

ReMCP distribution releases are promoted only after independently reviewed
private sources, public projection parity, exact Windows native functional/
Kaspersky acceptance and properly signed immutable release assets.
