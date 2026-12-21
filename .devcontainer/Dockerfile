FROM mcr.microsoft.com/devcontainers/typescript-node:4-24-bookworm

# Pre-create the Claude config dir node-owned so the state volume mounted here initializes
# node-owned; otherwise Docker creates it root-owned and Claude can't write to it.
RUN mkdir -p /home/node/.claude && chown -R node:node /home/node/.claude

# Per-user install (~/.local/bin); the binary self-updates at runtime. The installer drops a stub
# ~/.claude.json with a baked-in machine/user ID that CLAUDE_CONFIG_DIR shadows at runtime, so it
# is removed to avoid every container from this image sharing those IDs.
USER node
RUN curl -fsSL https://claude.ai/install.sh | bash \
    && rm -f /home/node/.claude.json
USER root
