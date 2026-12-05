/**
 * Minimal server-sent-events reader for the chat-completions stream: splits a growing
 * text buffer into complete events and returns their `data:` payloads, keeping any
 * partial event for the next read.
 */
export function takeSseEvents(buffer: string): { data: string[]; rest: string } {
  const normalised = buffer.replace(/\r\n?/g, '\n');
  const parts = normalised.split('\n\n');
  const rest = parts.pop() ?? '';
  const data: string[] = [];
  for (const part of parts) {
    const lines = part
      .split('\n')
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).replace(/^ /, ''));
    if (lines.length > 0) data.push(lines.join('\n'));
  }
  return { data, rest };
}

export interface StreamDelta {
  content: string;
  finishReason: string | null;
  usage: { prompt_tokens: number; completion_tokens: number } | null;
  model: string | null;
  error: { message: string; code: string | null } | null;
  done: boolean;
}

interface ChunkShape {
  model?: string;
  choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[];
  usage?: { prompt_tokens: number; completion_tokens: number } | null;
  error?: { message?: string; code?: string | null };
}

/** Interpret one `data:` payload of an OpenAI-format chat-completions stream. */
export function readChunk(payload: string): StreamDelta {
  const empty: StreamDelta = {
    content: '',
    finishReason: null,
    usage: null,
    model: null,
    error: null,
    done: false,
  };
  if (payload.trim() === '[DONE]') return { ...empty, done: true };
  let chunk: ChunkShape;
  try {
    chunk = JSON.parse(payload) as ChunkShape;
  } catch {
    return empty;
  }
  if (chunk.error) {
    return {
      ...empty,
      error: {
        message: chunk.error.message ?? 'The stream failed.',
        code: chunk.error.code ?? null,
      },
    };
  }
  const choice = chunk.choices?.[0];
  return {
    ...empty,
    content: choice?.delta?.content ?? '',
    finishReason: choice?.finish_reason ?? null,
    usage: chunk.usage ?? null,
    model: chunk.model ?? null,
  };
}
