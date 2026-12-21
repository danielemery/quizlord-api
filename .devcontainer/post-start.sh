#!/usr/bin/env bash
set -euo pipefail

# Switch from legacy iptables to nftables backend. Required because the legacy iptables
# can't initialize the NAT table on some host kernels (e.g., GitHub Codespaces), causing
# Docker daemon to fail with "iptables: can't initialize iptables table 'nat'".
sudo update-alternatives --set iptables /usr/sbin/iptables-nft 2>/dev/null || true
sudo update-alternatives --set ip6tables /usr/sbin/ip6tables-nft 2>/dev/null || true

# Seed Claude's global config from the host's read-only ~/.claude mount. Runs on every start so
# host edits appear after a restart. The host is the source of truth: these items are overwritten
# unconditionally, so in-container changes to settings.json (e.g. via /config) are reverted.
# Copied rather than bind-mounted per file so a file the host lacks is skipped instead of
# becoming an empty directory.
if [ -d ~/.claude-host ]; then
  for item in AGENTS.md CLAUDE.md settings.json skills; do
    if [ -e ~/.claude-host/"$item" ]; then
      rm -rf ~/.claude/"$item"
      cp -R ~/.claude-host/"$item" ~/.claude/"$item"
    fi
  done
fi
