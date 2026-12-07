/**
 * core/index.ts
 *
 * The public surface of core/: everything a host needs to read a form and write
 * marks back into it. Two hosts today — the web app/extension and the Node CLI
 * that backs the agent skill.
 *
 * ⚠ RULES FOR EVERYTHING UNDER core/, enforced by `npm run typecheck:core`
 * (tsconfig.core.json, which compiles core/ with no DOM lib):
 *   - no DOM, window, document, fetch, localStorage or chrome.*
 *   - no imports from copilot/, viewer/, editor/ or state/
 *   - no I/O: hosts pass bytes and pdf.js proxies in, get data and bytes out
 *   - pdfjs-dist is imported as a package; each host's bundler picks the build
 */

export { extractDocument, type Extraction } from "./extract.js";
export { flattenAnnotations, FLATTEN_FONT_PATH } from "./flatten.js";
export { projectLines } from "./project.js";

export type {
    AffordanceKind,
    DetectedField,
    PayloadLine,
    FieldGeometry,
    DetectionResult,
    MarkSource,
} from "./detect-field.js";
export type { GeometryRect, DocumentGeometry } from "./extract-geometry.js";
export type { ExtractedPage } from "./extract-text.js";
export type {
    Annotation,
    TextAnnotation,
    SymbolAnnotation,
    SignatureAnnotation,
    PdfRect,
} from "./annotations.js";

export { planFill } from "./place.js";
export type { FillEntry, FillPlan, Placement, PlacementStatus } from "./place.js";
export { createTextMeasurer, type TextMeasurer } from "./flatten.js";
