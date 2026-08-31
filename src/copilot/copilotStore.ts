/**
 * copilot/copilotStore.ts
 *
 * Provider credentials, the user's stated situation, and the copilot's two
 * results: per-field classifications and the question thread. Separate from
 * annotationStore deliberately — an AI response must never mark the document
 * dirty.
 *
 * ⚠ ONE key is persisted: { provider, apiKey }. Nothing else in this file may
 * ever reach storage — the context answers, the ask thread and now the chunk
 * list are the most personal things in the app and are in-memory only.
 * EXPLAINER §8.1.
 */

import { createStore } from "zustand/vanilla";
import { useStore } from "zustand";
import { classifyChunk, type FieldClassification } from "./classify";
import { chunkPayload, type Chunk } from "./chunk";
import { askQuestion, type AskTurn } from "./ask";
import { PROVIDER_CONFIG } from "./provider";
import { COPILOT_DEV } from "./dev";
import type { FieldGeometry, PayloadLine } from "./detect-field";
import { readStored, writeStored, removeStored } from "./storage";

export type Provider = "anthropic" | "openai" | "groq";

export const PROVIDERS: Array<{ id: Provider; label: string; keyLabel: string }> = [
    { id: "anthropic", label: "Anthropic (Claude)", keyLabel: "Anthropic API key" },
    { id: "openai", label: "OpenAI", keyLabel: "OpenAI API key" },
    { id: "groq", label: "Groq (free tier)", keyLabel: "Groq API key" },
];

/** The one key persistent storage is allowed to hold. */
const STORAGE_KEY = "copilot.credentials";

interface StoredCredentials {
    provider: Provider;
    apiKey: string;
}

// ---------------------------------------------------------------------------
// Chunk scheduling
// ---------------------------------------------------------------------------

/**
 * How many chunks are in flight at once.
 *
 * ⚠ ONE ON GROQ, AND NOT AS A COURTESY. Groq's free tier counts
 * max_completion_tokens toward its per-minute cap BEFORE the request runs, so
 * concurrent chunks compete for the budget they CLAIM rather than the budget
 * they use — four at once is rejected outright with nothing generated.
 */
const CONCURRENCY: Record<Provider, number> = {
    anthropic: 4,
    openai: 4,
    groq: 1,
};

/**
 * Serialised characters of owned lines per chunk, as a share of the provider's
 * output ceiling in tokens.
 *
 * Half, because Hebrew output costs roughly one token per character and a
 * verdict is longer than the line it describes. Measured, not assumed: page 1
 * of the fixture is ~8,000 characters against an 8,000-token ceiling and
 * truncated on one run in three — so an equal ratio is already too close.
 */
const BUDGET_CHARS_PER_MAX_TOKEN = 0.5;

/** One chunk's progress. The panel renders these directly. */
export interface ChunkProgress {
    index: number;
    /** Pages the chunk's owned lines fall on. For "page 2–3". */
    pages: number[];
    lineCount: number;
    state: "pending" | "running" | "done" | "failed";
    /** Set only when state is "failed". Already written for a user. */
    error: string | null;
}

interface CopilotState {
    provider: Provider;
    apiKey: string;
    /** False until storage has been read, so the UI doesn't flash an empty key
     *  field at a user who already has one saved. */
    credentialsLoaded: boolean;

    /** "What is this document?" — free text, in-memory only. */
    documentDescription: string;
    /** "What do you need to do?" — free text, in-memory only. */
    goal: string;

    /**
     * ⚠ Keyed by `ref ?? id`, per FIELD. A line can carry several verdicts.
     *
     * ⚠ MERGED ACROSS CHUNKS, never replaced. Chunks own disjoint line ids, so
     * two of them can never write the same key and there is no conflict rule to
     * get wrong — that disjointness is the whole reason merging is safe.
     */
    classifications: Map<string, FieldClassification>;

    /**
     * Run-level status, DERIVED from the chunks rather than set independently.
     * Kept so the panel has one thing to ask about the run as a whole; per-chunk
     * detail lives in `chunks`.
     */
    status: "idle" | "loading" | "done" | "error";
    /** Only set when the whole run failed. A single bad chunk is not this. */
    error: string | null;

    /** Progress rows, in order. Empty until a run starts. */
    chunks: ChunkProgress[];

    /**
     * The chunks themselves, so one failed chunk can be retried without redoing
     * the rest.
     *
     * ⚠ IN-MEMORY ONLY, like everything else here except the credentials, and it
     * holds document text. persist() takes StoredCredentials precisely so this
     * cannot reach disk by accident. EXPLAINER §8.1.
     */
    chunkList: Chunk[];

    /**
     * Completed exchanges, oldest first.
     *
     * ⚠ Every turn has BOTH a question and an answer. ask.ts resends the tail as
     * history, so a half-turn would upload `A:` followed by nothing — which is
     * why the in-flight question lives in pendingQuestion instead.
     */
    askThread: AskTurn[];
    /** In flight, shown immediately so the UI doesn't look frozen. */
    pendingQuestion: string | null;
    /** No "done": the thread itself is the result. Idle after a good answer. */
    askStatus: "idle" | "loading" | "error";
    askError: string | null;

    loadCredentials: () => Promise<void>;
    setProvider: (provider: Provider) => void;
    setApiKey: (apiKey: string) => void;
    setDocumentDescription: (text: string) => void;
    setGoal: (text: string) => void;
    clearCredentials: () => Promise<void>;

    runClassification: (
        payload: PayloadLine[],
        geometry: Map<string, FieldGeometry>,
    ) => Promise<void>;
    /** Re-run ONE chunk. Costs one chunk, not the run. */
    retryChunk: (index: number) => Promise<void>;
    /** Resolves true when an answer landed — see the comment on the action. */
    ask: (payload: PayloadLine[], question: string) => Promise<boolean>;
    resetResults: () => void;
}

/**
 * ⚠⚠ STALE-RESULT GUARD. Line ids are array positions and shift on every
 * re-extraction, so a chunk that lands after a different document was opened
 * would write verdicts keyed to ids that now mean other lines — silently, and
 * looking entirely plausible on screen.
 *
 * Module scope rather than store state on purpose: it must be readable
 * synchronously inside an await chain without a get(), and nothing should be
 * able to render it.
 */
let runToken = 0;

export const copilotStore = createStore<CopilotState>((set, get) => ({
    provider: "anthropic",
    apiKey: "",
    credentialsLoaded: false,

    documentDescription: "",
    goal: "",

    classifications: new Map(),
    status: "idle",
    error: null,
    chunks: [],
    chunkList: [],

    askThread: [],
    pendingQuestion: null,
    askStatus: "idle",
    askError: null,

    /**
     * Classify the WHOLE document, in parallel, merging verdicts as they land.
     *
     * ⚠ Takes geometry only to choose chunk boundaries. It does not reach the
     * model: chunkPayload returns indices into the payload, and projectLines
     * remains the one serialisation of document data. EXPLAINER §5.1.
     */
    async runClassification(payload, geometry) {
        const { provider, apiKey, documentDescription, goal, status } = get();

        // Guard against a double-click firing two runs: the second's chunks
        // would interleave with the first's and the progress rows would flip.
        if (status === "loading") return;

        const config = PROVIDER_CONFIG[provider];
        const chunkList = chunkPayload(payload, geometry, {
            budgetChars: Math.round(config.maxTokens * BUDGET_CHARS_PER_MAX_TOKEN),
        });

        if (chunkList.length === 0) {
            set({ status: "done", error: null, chunks: [], chunkList: [] });
            return;
        }

        const token = ++runToken;

        set({
            // ⚠ Cleared here, not merged into. A new run over the same document
            // must not leave verdicts from the previous partition behind: the
            // boundaries can differ, and a stale verdict has no chunk to retry.
            classifications: new Map(),
            status: "loading",
            error: null,
            chunkList,
            chunks: chunkList.map((chunk) => ({
                index: chunk.index,
                pages: chunk.pages,
                lineCount: chunk.owned.length,
                state: "pending" as const,
                error: null,
            })),
        });

        // A shared cursor rather than a batched Promise.all: batching idles the
        // whole pool waiting for the slowest member of each batch, and chunk
        // durations vary by a factor of two or more.
        let next = 0;
        const workers = Array.from(
            { length: Math.min(CONCURRENCY[provider], chunkList.length) },
            async () => {
                while (true) {
                    const index = next++;
                    if (index >= chunkList.length) return;
                    if (token !== runToken) return;

                    await runOneChunk(
                        chunkList[index],
                        { documentDescription, goal },
                        provider,
                        apiKey,
                        token,
                        set,
                        get,
                    );
                }
            },
        );

        await Promise.all(workers);

        if (token !== runToken) return;

        const chunks = get().chunks;
        const failed = chunks.filter((c) => c.state === "failed");

        set({
            // ⚠ "error" only when EVERY chunk failed. One bad chunk out of five
            // still leaves four pages of usable verdicts on screen, and calling
            // that a failed run throws them away in the UI.
            status: failed.length === chunks.length ? "error" : "done",
            error:
                failed.length === chunks.length
                    ? failed[0]?.error ?? "The copilot couldn't read this document."
                    : null,
        });
    },

    /**
     * ⚠ Does NOT clear the other chunks' verdicts. Retry is per chunk precisely
     * so a transient rate limit costs one chunk's worth of work.
     */
    async retryChunk(index) {
        const { chunkList, chunks, provider, apiKey, documentDescription, goal } = get();

        const chunk = chunkList[index];
        if (!chunk || chunks[index]?.state === "running") return;

        // Reuses the CURRENT token rather than taking a new one: a retry belongs
        // to the run whose partition produced this chunk, and taking a new token
        // would orphan any sibling chunks still in flight.
        const token = runToken;

        set({ status: "loading", error: null });

        await runOneChunk(
            chunk,
            { documentDescription, goal },
            provider,
            apiKey,
            token,
            set,
            get,
        );

        if (token !== runToken) return;

        const settled = get().chunks;
        const failed = settled.filter((c) => c.state === "failed");

        set({
            status: failed.length === settled.length ? "error" : "done",
            error: null,
        });
    },

    /**
     * ⚠ INDEPENDENT OF CLASSIFICATION ON PURPOSE. Reads no `status`, requires no
     * `classifications`, and is not blocked while a classification runs — that
     * independence is what makes it the live fallback. EXPLAINER §5.6.
     *
     * ⚠ Returns a boolean because the panel owns the textarea's text: it clears
     * only on success, so a failed request leaves the question there to retry.
     */
    async ask(payload, question) {
        const { provider, apiKey, documentDescription, goal, askStatus, askThread } = get();

        if (askStatus === "loading") return false;

        const trimmed = question.trim();
        if (trimmed === "") {
            set({ askStatus: "error", askError: "Type a question first." });
            return false;
        }

        set({ pendingQuestion: trimmed, askStatus: "loading", askError: null });

        const result = await askQuestion({
            payload,
            context: { documentDescription, goal },
            // From the snapshot above, not a fresh get(): the guard means no
            // other ask can have landed in between.
            history: askThread,
            question: trimmed,
            provider,
            apiKey,
        });

        if (!result.ok) {
            // pendingQuestion records something in flight, and nothing is. The
            // question survives in the panel's textarea.
            set({ pendingQuestion: null, askStatus: "error", askError: result.error });
            return false;
        }

        set({
            askThread: [...get().askThread, { question: trimmed, answer: result.answer }],
            pendingQuestion: null,
            askStatus: "idle",
            askError: null,
        });

        return true;
    },

    /**
     * Credentials and context survive a new document; results do not.
     *
     * ⚠ The thread is document-specific too. An answer about the old form isn't
     * merely stale, it is wrong — and it would be resent as history, teaching
     * the model about a document that is no longer open. Line ids are array
     * positions and shift on every re-extraction.
     *
     * ⚠ Bumps the run token, so chunks still in flight from the previous
     * document cannot write into the new one's results.
     */
    resetResults() {
        runToken += 1;

        set({
            classifications: new Map(),
            status: "idle",
            error: null,
            chunks: [],
            chunkList: [],
            askThread: [],
            pendingQuestion: null,
            askStatus: "idle",
            askError: null,
        });
    },

    async loadCredentials() {
        try {
            const saved = await readStored<StoredCredentials>(STORAGE_KEY);

            set({
                provider: saved?.provider ?? "anthropic",
                apiKey: saved?.apiKey ?? "",
                credentialsLoaded: true,
            });
        } catch {
            // Not fatal — the user can paste a key for this session. No error
            // detail: a storage exception can echo the value it was handling.
            set({ credentialsLoaded: true });
        }
    },

    setProvider(provider) {
        if (provider === get().provider) return;

        // Clearing the key on switch is required, not tidiness: an Anthropic key
        // sent to OpenAI produces an auth error that reads like a broken
        // integration, and the user has no reason to suspect a stale field.
        set({ provider, apiKey: "" });
        void persist({ provider, apiKey: "" });
    },

    setApiKey(apiKey) {
        set({ apiKey });
        void persist({ provider: get().provider, apiKey });
    },

    setDocumentDescription(documentDescription) {
        set({ documentDescription });
    },

    setGoal(goal) {
        set({ goal });
    },

    async clearCredentials() {
        set({ apiKey: "" });

        try {
            await removeStored(STORAGE_KEY);
        } catch {
            // Nothing useful to do — the in-memory value is already gone, which
            // is what the user asked for.
        }
    },
}));

// ---------------------------------------------------------------------------
// One chunk
// ---------------------------------------------------------------------------

type SetState = (partial: Partial<CopilotState>) => void;
type GetState = () => CopilotState;

/**
 * Run one chunk and fold its result into the store. Never throws — classifyChunk
 * returns failures as values, and under concurrency that matters more, not less:
 * a rejection here would take down the worker and silently strand every chunk it
 * had not yet picked up.
 */
async function runOneChunk(
    chunk: Chunk,
    context: { documentDescription: string; goal: string },
    provider: Provider,
    apiKey: string,
    token: number,
    set: SetState,
    get: GetState,
): Promise<void> {
    set({ chunks: withChunkState(get().chunks, chunk.index, "running", null) });

    const result = await classifyChunk(chunk, context, provider, apiKey);

    // ⚠ Checked AFTER the await, every time. The user can open another document
    // while four requests are in flight, and a late reply writing verdicts keyed
    // to shifted line ids is the failure this guard exists for.
    if (token !== runToken) return;

    if (!result.ok) {
        set({
            chunks: withChunkState(get().chunks, chunk.index, "failed", result.error),
        });
        return;
    }

    if (COPILOT_DEV) {
        const withRef = result.classifications.filter((c) => c.ref);

        // ⚠ Logs the FULL array, not withRef. Printing the filtered subset
        // beside an unfiltered count read as a silent data loss for three
        // debugging rounds. EXPLAINER §9.6.
        console.log(
            `[copilot] chunk ${chunk.index}: ${result.classifications.length} verdicts, ` +
            `${withRef.length} with a ref:`,
            result.classifications,
        );
    }

    // ⚠ A NEW Map, copied from the CURRENT state rather than from a snapshot
    // taken before the await. Three other chunks may have landed while this one
    // was in flight, and mutating in place would not re-render besides.
    const merged = new Map(get().classifications);
    for (const verdict of result.classifications) merged.set(verdict.ref ?? verdict.id, verdict);

    set({
        classifications: merged,
        chunks: withChunkState(get().chunks, chunk.index, "done", null),
    });
}

/** Replace one chunk's progress row, leaving the others identical. */
function withChunkState(
    chunks: ChunkProgress[],
    index: number,
    state: ChunkProgress["state"],
    error: string | null,
): ChunkProgress[] {
    return chunks.map((chunk) =>
        chunk.index === index ? { ...chunk, state, error } : chunk,
    );
}

/**
 * ⚠⚠ TAKES StoredCredentials, NOT A PARTIAL STATE. That signature is the only
 * thing keeping the context answers, the ask thread and the chunk list off disk.
 * Widening it breaks the privacy claim and nothing would flag it.
 * EXPLAINER §8.1.
 */
async function persist(credentials: StoredCredentials): Promise<void> {
    try {
        await writeStored(STORAGE_KEY, credentials);
    } catch {
        // Non-fatal: the session keeps working, the key just won't survive a
        // reload. Silent, because the alternative is a toast per keystroke.
    }
}

/**
 * React binding, mirroring useAnnotationStore. This store MAY import React,
 * unlike state/ — nothing in the background worker needs credentials.
 */
export function useCopilotStore<T>(selector: (state: CopilotState) => T): T {
    return useStore(copilotStore, selector);
}