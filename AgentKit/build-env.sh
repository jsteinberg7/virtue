# Source from the repository root before compiling a target that uses VirtueAgentKit.
agentkit_scratch=${VIRTUE_AGENTKIT_BUILD_DIR:-"$PWD/AgentKit/.build"}
agentkit_build() {
    swift build --package-path AgentKit --scratch-path "$agentkit_scratch" \
        --force-resolved-versions -c release --product VirtueAgentKit "$@"
}
agentkit_build
agentkit_bin=$(agentkit_build --show-bin-path)

swiftc_with_agentkit() {
    swiftc -I "$agentkit_bin" -I "$agentkit_bin/Modules" -L "$agentkit_bin" -lVirtueAgentKit "$@"
}
