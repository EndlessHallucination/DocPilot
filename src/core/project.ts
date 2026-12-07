/**
 * core/project.ts
 *
 * The one serialisation of document data for a model. Whatever reads a form —
 * the web app's provider call or the agent reading `docpilot extract` — sees
 * exactly what this returns.
 */

import type { PayloadLine } from "./detect-field.js";

/**
 * ⚠⚠ THIS IS THE PRIVACY BOUNDARY. Everything above it may hold coordinates;
 * nothing below it does.
 *
 * Rebuilt field by field rather than spread — `{ ...line }` would upload any
 * property added to PayloadLine later, silently and forever. Cell counts and
 * refs cross deliberately; nothing else does. EXPLAINER §5.1.
 *
 * Used by the web app (classify.ts, ask.ts, chunk.ts) AND by the CLI's
 * `extract`, which prints exactly this shape for the agent. One function, one
 * audit — do not write a second one. chunk.ts measures line sizes THROUGH this
 * function rather than off PayloadLine directly, so a property that is held but
 * never uploaded cannot inflate the estimate.
 */
export function projectLines(payload: PayloadLine[]) {
    return payload.map((line) => ({
        id: line.id,
        page: line.page,
        text: line.text,
        ...(line.fields
            ? {
                fields: line.fields.map((f) => ({
                    ref: f.ref,
                    kind: f.kind,
                    ...(f.count !== undefined ? { count: f.count } : {}),
                    ...(f.label ? { label: f.label } : {}),
                })),
            }
            : {}),
        ...(line.unreliableText ? { unreliableText: true } : {}),
    }));
}
