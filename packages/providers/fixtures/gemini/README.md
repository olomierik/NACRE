# gemini fixtures

Wire-format fixtures for `generateContent` / `streamGenerateContent?alt=sse`, built from the
field definitions in the Gemini API reference (fetched 2026-12-02):
https://aistudio.google.com/api-reference/generate-content.md.txt (GenerateContentResponse,
Candidate, FinishReason, UsageMetadata, Part incl. `thought` / `thoughtSignature`).
The reference pages carry no full JSON response samples, so these are assembled from that
schema rather than recorded. Error bodies follow the Google API error shape
(`{"error":{"code","message","status"}}`). Model names are placeholders.
