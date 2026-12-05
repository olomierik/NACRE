/**
 * Known-answer prompts for onboarding and spot checks. Any honest instruction-tuned model
 * answers these at temperature 0; a wrong model, a broken quantisation or a fake server
 * does not. Comparing against a reference provider on live traffic comes with M11.
 */
export interface SuitePrompt {
  id: string;
  prompt: string;
  expect: RegExp;
}

export const SPOT_CHECK_SUITE: readonly SuitePrompt[] = [
  { id: 'arith-add', prompt: 'What is 17 + 25? Reply with only the number.', expect: /\b42\b/ },
  {
    id: 'capital-fr',
    prompt: 'What is the capital of France? Reply with one word.',
    expect: /\bparis\b/i,
  },
  {
    id: 'compare',
    prompt: 'Which number is larger, 9 or 12? Reply with only the number.',
    expect: /\b12\b/,
  },
  {
    id: 'echo-ok',
    prompt: 'Reply with exactly the word OK and nothing else.',
    expect: /^\W*ok\W*$/i,
  },
  {
    id: 'days-week',
    prompt: 'How many days are in a week? Reply with only the number.',
    expect: /\b7\b|\bseven\b/i,
  },
];

/** Onboarding passes with at least this many correct answers. */
export const ONBOARDING_MIN_CORRECT = 4;

export function grade(prompt: SuitePrompt, content: string | null | undefined): boolean {
  return typeof content === 'string' && prompt.expect.test(content.trim());
}
