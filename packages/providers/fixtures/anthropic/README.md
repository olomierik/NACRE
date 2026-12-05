# anthropic fixtures

- `stream.sse`, `stream-tool-use.sse`, `stream-thinking.sse`: raw SSE copied verbatim from the
  "Full HTTP stream response" examples in https://platform.claude.com/docs/en/build-with-claude/streaming.md
  (fetched 2026-12-02).
- `message*.json`: Message objects in the documented response shape
  (https://platform.claude.com/docs/en/api/messages/create.md).
- `error-*.json`: error bodies in the documented shape (`{"type":"error","error":{type,message}}`).
- `stream-error.sse`: an `error` event mid-stream, as documented under "Error events".
