/**
 * Merge a voice transcript into any existing composer draft without overwriting typed text.
 */
export function mergeTranscriptIntoDraft(existingDraft: string, transcript: string): string {
  const cleanTranscript = transcript.trim();
  if (cleanTranscript.length === 0) {
    return existingDraft;
  }
  if (existingDraft.trim().length === 0) {
    return cleanTranscript;
  }
  if (/\s$/.test(existingDraft)) {
    return `${existingDraft}${cleanTranscript}`;
  }
  return `${existingDraft} ${cleanTranscript}`;
}
