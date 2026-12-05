import { describe, expect, it } from 'vitest';
import { passwordProblem } from './password';

describe('passwordProblem', () => {
  it('accepts a long, varied password', () => {
    expect(passwordProblem('correct horse battery staple')).toBeNull();
  });
  it('rejects short, repetitive and email-based passwords', () => {
    expect(passwordProblem('short')).toMatch(/12/);
    expect(passwordProblem('aaaaaaaaaaaaaaaa')).toMatch(/repetitive/);
    expect(passwordProblem('ada.lovelace-2026!', 'ada.lovelace@example.com')).toMatch(/email/);
  });
});
