# openai_compat fixtures

Recorded-format fixtures for the OpenAI Chat Completions wire format, matching the
official SDK types (openai npm 7.68.0, `resources/chat/completions/completions.d.ts`).
Contract tests replay them through the adapter so format regressions are caught.
Model names inside are placeholders — real names live in the database.
