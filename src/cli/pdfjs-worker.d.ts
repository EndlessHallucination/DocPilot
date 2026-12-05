// The legacy worker ships without type declarations. open-pdf.ts only hands the
// module object to pdf.js, so its shape doesn't matter here.
declare module "pdfjs-dist/legacy/build/pdf.worker.mjs" {
    export const WorkerMessageHandler: unknown;
}
