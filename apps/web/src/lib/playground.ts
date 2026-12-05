/**
 * What to show in place of a model reply that finished without any visible text, so the
 * playground never leaves a silent, empty bubble. The common case is a reasoning model that
 * spent the whole max_tokens budget thinking (finish_reason "length").
 */
export function emptyReplyNote(
  finishReason: string | null,
  completionTokens: number | null,
): string {
  if (finishReason === 'length') {
    const used =
      completionTokens !== null
        ? `all ${String(completionTokens)} output tokens`
        : 'its output budget';
    return `No text: the model used ${used} before writing a reply (reasoning models think first). Raise Max output tokens and try again.`;
  }
  if (finishReason === 'content_filter') return 'No text: the provider filtered the reply.';
  if (finishReason === 'tool_calls')
    return 'The model asked to call a tool; the playground does not run tools.';
  return 'The model returned no text.';
}

/** Short label for the run summary when the reply was cut off or filtered. */
export function finishLabel(finishReason: string | null): string | null {
  if (finishReason === 'stopped') return 'stopped';
  if (finishReason === 'length') return 'hit max tokens';
  if (finishReason === 'content_filter') return 'filtered';
  return null;
}
