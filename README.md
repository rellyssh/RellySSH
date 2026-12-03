<div align="center">

# ⚡ RellySSH

### **The Modern, Free & Open-Source SSH Client You Actually Own.**

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg?style=flat-square)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/rellyssh/RellySSH?style=flat-square&color=yellow)](https://github.com/rellyssh/RellySSH/stargazers)
[![TypeScript](https://img.shields.io/badge/TypeScript-Ready-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Website](https://img.shields.io/badge/Website-rellyssh.github.io-21d4f5?style=flat-square&logo=google-chrome&logoColor=white)](https://rellyssh.github.io/RellySSH/)
[![Electron](https://img.shields.io/badge/Electron-Desktop-47848F?style=flat-square&logo=electron&logoColor=white)](https://www.electronjs.org/)
[![Support on Cafecito](https://img.shields.io/badge/Support%20on-Cafecito-orange?style=flat-square&logo=coffeescript)](https://cafecito.app/rellyssh)

<p align="center">
  <b>Tired of paid subscriptions, bloated cloud locks, and clunky terminals?</b><br>
  RellySSH combines lightning-fast local and remote terminal management with military-grade, portable <code>.vault</code> encryption.
</p>

[**🌐 Official Website**](https://rellyssh.github.io/RellySSH/) •
[**Features**](#-features) •
[**Why Not Termius or XPipe?**](#-why-rellyssh-over-the-alternatives) •
[**Security Architecture**](#-vault-security--zero-knowledge) •
[**Quick Start**](#-quick-start) •
[**Support & Cafecito**](#-support-the-project)

---

</div>

## SSH server identity and hybrid key exchange

On desktop, RellySSH compares the server's host key against a fingerprint saved locally for that hostname and port. If RellySSH has no saved fingerprint and OpenSSH is available, it also accepts an exact key match in the standard local `known_hosts` files. A changed fingerprint saved in RellySSH still requires manual verification. A key marked as revoked in those OpenSSH files is rejected.

On a first connection, you can save the presented key and connect with **Confiar y conectar**. RellySSH will block later connections if the key changes. If you have an independent fingerprint, use **Verificar una huella por separado** to compare it before connecting. For a changed key, obtain the fingerprint from your server administrator or a trusted console. RellySSH shows the key type and the command for the corresponding default Linux key file.

For sensitive sessions, use a recent OpenSSH client from the local terminal. After verifying the host key in OpenSSH's `known_hosts`, require a hybrid exchange with the following command. Both ends need to support the algorithm.

```sh
ssh -o StrictHostKeyChecking=yes -o KexAlgorithms=mlkem768x25519-sha256 user@server.example
```

The integrated desktop SSH client uses `ssh2`. The connection badge shows the negotiated key exchange on hover. Android currently lacks a native SSH transport.

For releases starting with v1.3.2, verify the provenance of `SHA256SUMS.txt` with the GitHub CLI, then use the manifest to check the files you downloaded. On Linux, the commands are:

```sh
gh attestation verify SHA256SUMS.txt --repo rellyssh/RellySSH --signer-workflow rellyssh/RellySSH/.github/workflows/release.yml
sha256sum --ignore-missing --check SHA256SUMS.txt
```

## 💡 Why RellySSH Over the Alternatives?

Are you fed up with the current state of SSH clients? So were we.

| Feature / Aspect | **RellySSH** | **Termius** | **XPipe** |
| :--- | :---: | :---: | :---: |
| **Pricing** | **100% Free Forever (GPLv3)** | Expensive Monthly Subscriptions (~$10+/mo) | Tiered / Paid Editions |
| **Source Code** | **Fully Open Source** | Proprietary & Closed Source | Source-available / Dual License |
| **Cloud Dependency** | **Zero Cloud Lock-in (Local-First)** | Mandatory Cloud Accounts for sync | Complex desktop daemon dependencies |
| **Credential Storage** | **Hardware-hardened Argon2id + AES-256-GCM** | Third-party cloud servers | Local config / varying security |
| **Performance & Weight** | **Clean, minimal, fast start** | Heavy background services & telemetry | Java/JavaFX overhead & complex install |
| **Sync Freedom** | **Sync `.vault` files anywhere (Git, Drive, Nextcloud)** | Locked to Termius cloud | Custom sync schemes |
| **Telemetry & Trackers** | **0% Trackers, 100% Privacy** | Invasive tracking & analytics | Community concerns regarding telemetry |

> *"Stop paying \$120 a year just to SSH into your own VPS. RellySSH gives you ultimate power, sleek design, and total sovereignty over your server keys."*

---

## ✨ Features

- 🔐 **Zero-Knowledge Encrypted Vault (`.vault`)**:
  - Secure your hosts, SSH private keys (RSA, Ed25519), passwords, and passphrases in a standalone, portable file.
  - Powered by **Argon2id (RFC 9106)** and **AES-256-GCM** with a Two-Tier KEK/DEK architecture.
  - Safe to commit to a private GitHub repo, Dropbox, or Syncthing.
- ⚡ **Native-Grade Terminal Experience**:
  - Powered by `xterm.js` with full 256-color support, clipboard integration, and dynamic window resizing.
  - Seamlessly switch between remote **SSH sessions** and **Local terminals** (bash, zsh, PowerShell).
- 🎨 **Minimal & Modern Aesthetic**:
  - Built with **Radix UI Themes** and **Lucide Icons** — clean typography, sleek dark mode, and zero clutter.
- 🔄 **Non-Destructive Vault Migrations**:
  - Seamlessly opens older format vaults (V1 PBKDF2) and upgrades them safely to V2 (Argon2id) with atomic backups and validation before write.
- 🛡️ **Tunable Security Profiles**:
  - Choose between **Standard** (2s calibration), **Strong** (5s), and **Maximum Brute-Force Resistance** (10s target derivational complexity).
- 🌐 **True Cross-Platform**:
  - Runs natively on **Linux**, **macOS**, **Windows**, and **Android**.
- ☁️ **GitHub Zero-Knowledge Cloud Sync & Backup**:
  - Link your GitHub account with a Personal Access Token to backup and synchronize your `.vault` across desktop and mobile devices via a private GitHub Gist.
  - **Zero-Knowledge Guarantee**: Only the encrypted ciphertext (Argon2id + AES-256-GCM) is uploaded. Master passwords, server credentials, and SSH keys are never transmitted.
  - **Auto-Sync**: Automatically updates your backup whenever servers or keys are modified, with manual one-click Push/Pull.
  - **Instant Cross-Device Restore**: Download and decrypt your vault directly from the Unlock Screen on any new machine or phone.

---

### 🍏 Note for macOS Users (Gatekeeper / "App damaged" warning)

Because RellySSH is independent, open-source software and is not signed with a proprietary paid Apple Developer ID certificate, macOS Gatekeeper may display a dialog claiming:
> *"RellySSH está dañado y no se puede abrir. Deberías trasladarlo a la papelera."*

This is a **false positive** caused by macOS quarantine flags on downloaded binaries. To open the app:
1. Open your Terminal.
2. Run this single command to remove the quarantine attribute:
   ```bash
   xattr -cr /Applications/RellySSH.app
   ```
   *(Or if running directly from your Downloads folder: `xattr -cr ~/Downloads/RellySSH.app`)*
3. Launch RellySSH normally!

---

### 📱 Android Version (Mobile)

RellySSH includes full support for Android via **Capacitor**:
```bash
# Build web bundle and sync assets to Android project
npm run build
npx cap sync android

# Build the Android APK using Gradle
cd android
./gradlew assembleDebug
```
The compiled APK will be located at `android/app/build/outputs/apk/debug/app-debug.apk`. Alternatively, download the pre-compiled `.apk` from our [GitHub Releases](https://github.com/rellyssh/RellySSH/releases).

---

## 🔒 Vault Security & Zero-Knowledge

RellySSH does not have backend servers, databases, or cloud accounts. **Your keys belong to you.**

```
Master Password ──> Argon2id (RFC 9106, 64-256 MiB RAM) ──> KEK (Key Encryption Key)
                                                                │
                                    ┌───────────────────────────┴──────────────────────────┐
                                    ▼                                                      ▼
                       [Wrapped DEK in AES-256-GCM]                       [Encrypted Payload: Servers & Keys]
```

- **Two-Tier DEK/KEK Architecture**: Change your master password in milliseconds without re-encrypting your entire database of servers and keys.
- **ASIC / GPU Resistance**: Argon2id demands physical memory (64 to 256 MiB), rendering brute-force cracking clusters economically unviable.
- **Atomic File Operations**: Upgrades and file writes are executed via staging files with integrity pre-verification. Your original vault is never corrupted.

Read our complete [Architecture & Security Specification](docs/ARCHITECTURE.md).

---

## 🚀 Quick Start

### Prerequisites
- [Node.js](https://nodejs.org/) (>= 18.0)
- `npm` or `pnpm`

### Installation

```bash
# Clone the repository
git clone https://github.com/rellyssh/RellySSH.git
cd RellySSH

# Install dependencies
npm install

# Run in development mode (with Hot Module Replacement)
npm run dev
```

### Production Build

```bash
# Compile TypeScript & Package Electron bundles
npm run build
```

---

## 🤝 Contributing

We welcome contributions of all kinds! Whether it's reporting an issue, proposing an SFTP browser, or adding a new theme:

1. Read our [Contributing Guide](CONTRIBUTING.md).
2. Check out our open issues or submit a pull request.
3. Help us spread the word and grow the community!

---

## ☕ Support the Project

RellySSH is independent, open-source software built for the developer community under the **GNU General Public License v3.0**.

If RellySSH saves you from paying subscription fees or makes your sysadmin life easier, please consider supporting its ongoing development:

<div align="center">

[![Support on Cafecito](https://img.shields.io/badge/Support%20on-Cafecito-orange?style=for-the-badge&logo=coffeescript)](https://cafecito.app/rellyssh)

**[👉 Buy us a coffee on Cafecito (cafecito.app/rellyssh)](https://cafecito.app/rellyssh)**

Your support funds:
- 🚀 Development of new features (SFTP file manager, port forwarding, terminal tabs).
- 🐛 Continuous bug fixes, OS platform testing & cryptographic auditing.
- 🐧 First-class Linux, Windows, and macOS packaging (.deb, .rpm, .AppImage, .exe, .dmg).

</div>

---

## ⭐ Star History

If you love what we are building, please **leave a star ⭐** on this repo! It costs nothing and directly helps RellySSH stand up against proprietary paid tools.

---

## 📄 License

RellySSH is distributed under the **GNU General Public License v3.0 or later** (GPL-3.0-or-later). See [LICENSE](LICENSE) for complete details.

*RellySSH — Your servers. One secure place.*
