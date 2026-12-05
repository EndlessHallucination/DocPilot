/**
 * cli/node-env.ts
 *
 * Globals pdf.js expects, set BEFORE pdf.js loads. Must be the FIRST import of
 * the entry point (docpilot.ts) — ES modules evaluate in import order, pdf.js
 * probes these at module load, and core/ reaches pdf.js on its own import chain.
 *
 * Two modes, decided once here:
 *   - @napi-rs/canvas installed next to the skill → real DOMMatrix/Path2D, and
 *     `preview` can render. pdf.js finds the same package on its own.
 *   - not installed (the default) → STUBS. extract and fill never render; they
 *     read text and operator lists, so the names only need to exist.
 *
 * ⚠ Real-before-stub matters: pdf.js keeps whatever DOMMatrix it finds, so a
 * stub claimed first would leave rendering broken even with canvas installed.
 */

import { createRequire } from "node:module";

/** The subset of @napi-rs/canvas that preview uses. */
export interface NativeCanvas {
    createCanvas(width: number, height: number): {
        getContext(kind: "2d"): CanvasContext;
        encode(format: "png"): Promise<Uint8Array>;
    };
    DOMMatrix: unknown;
    Path2D: unknown;
}

export interface CanvasContext {
    strokeStyle: string;
    fillStyle: string;
    lineWidth: number;
    font: string;
    strokeRect(x: number, y: number, w: number, h: number): void;
    fillRect(x: number, y: number, w: number, h: number): void;
    fillText(text: string, x: number, y: number): void;
    measureText(text: string): { width: number };
}

function loadCanvas(): NativeCanvas | null {
    try {
        // Resolved from the bundle's own location — <skill>/scripts/ — so an
        // `npm install --prefix <skill>` is found, exactly as pdf.js finds it.
        // createRequire rather than import(): the bundler must not try to inline
        // a native module.
        return createRequire(import.meta.url)("@napi-rs/canvas") as NativeCanvas;
    } catch {
        return null;
    }
}

/** Null unless the optional native canvas is installed. */
export const nativeCanvas = loadCanvas();

const g = globalThis as Record<string, unknown>;

g.DOMMatrix ??= nativeCanvas?.DOMMatrix ?? class DOMMatrix {
    a = 1; b = 0; c = 0; d = 1; e = 0; f = 0;
};
g.Path2D ??= nativeCanvas?.Path2D ?? class Path2D {};

// pdf.js tries to load @napi-rs/canvas at module load and warns when it's
// absent. For extract/fill that's expected, and an agent reading stderr would
// take it for a failure. Drop exactly that one warning; let everything else
// through. preview reports a missing canvas itself, with the fix.
const warn = console.warn.bind(console);
console.warn = (...args: unknown[]) => {
    if (typeof args[0] === "string" && args[0].includes('Cannot load "@napi-rs/canvas"')) return;
    warn(...args);
};
