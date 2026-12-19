// The collector and offline parser both materialize a complete source as UTF-8 text.
// Use the replay worker's decoded-input ceiling for the complete linked source.
export const maxReplayInputBytes = 128 * 1024 * 1024;
export const maxAcquisitionInputs = 2_048;

// Keep a separate work bound for feeds that can pack many tiny or invalid rows in a
// single response. Charge at least 1 KiB per row against the decoded replay budget.
export const maxPagedRows = Math.floor(maxReplayInputBytes / 1024);

// Base64 chunks keep JSON escaping from consuming the source's decoded-input allowance.
export const evidenceChunkBytes = 768 * 1024;
export const maxReceiptBytes = 4 * Math.ceil(maxReplayInputBytes / 3) + 64 * 1024;

export function fixedDocumentLimits(
  source: {
    access: string;
    auth?: unknown;
    headers?: readonly unknown[];
    maxResponseBytes: number;
  },
  documentBytes: number,
) {
  return source.access === "public" && source.auth === undefined && !source.headers?.length
    ? { maxResponseBytes: maxReplayInputBytes, bufferResponseBytes: documentBytes }
    : { maxResponseBytes: Math.min(documentBytes, source.maxResponseBytes) };
}
