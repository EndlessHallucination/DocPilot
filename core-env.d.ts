// Globals that core/ may use because every host has them (browser and Node).
// Included ONLY by tsconfig.core.json — the main config gets the full DOM lib.
// Add to this list deliberately; each entry is a promise about every host.
declare const console: {
    log(...data: unknown[]): void;
    warn(...data: unknown[]): void;
    error(...data: unknown[]): void;
};
