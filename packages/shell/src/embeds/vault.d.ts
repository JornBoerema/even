// The app is type-checked in apps/vault-web, where its "@/" imports resolve.
// The shell only needs what it mounts.
export declare function VaultEmbed(): React.JSX.Element
// For the desktop app (apps/desktop/src/vault-bridge.ts).
export declare function answerBridge(input: unknown): Promise<unknown>
export declare function provideBridge(apply: (enabled: boolean) => void): void
