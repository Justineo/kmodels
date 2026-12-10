import { z } from "zod";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const discoveryRepairSchema = z.object({
  from: z.url(),
  to: z.url(),
  index_sha256: digest,
  original_count: z.number().int().nonnegative(),
  accepted_count: z.number().int().positive(),
  documents: z.array(z.object({ key: z.string(), url: z.url(), sha256: digest })).min(1),
});
export type DiscoveryRepair = z.infer<typeof discoveryRepairSchema>;

export const linkedBundleSchema = z.object({
  index: z.object({ url: z.url(), body: z.string().min(1) }),
  documents: z.array(z.object({ url: z.url(), body: z.string().min(1) })),
});

export type LinkedBundle = z.infer<typeof linkedBundleSchema>;

export function linkedDocumentBody(
  bundle: LinkedBundle,
  pathname: string,
  errorMessage: string,
): string {
  const matches = bundle.documents.filter(({ url }) => new URL(url).pathname === pathname);
  const document = matches[0];
  if (matches.length !== 1 || document === undefined) throw new Error(errorMessage);
  return document.body;
}
