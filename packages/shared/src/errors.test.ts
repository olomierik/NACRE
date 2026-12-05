import { describe, expect, it } from 'vitest';
import { apiErrorBody, apiErrorBodySchema } from './errors.js';

describe('apiErrorBody', () => {
  it('builds an OpenAI-shaped error with null defaults', () => {
    const body = apiErrorBody('invalid_request_error', 'bad');
    expect(body).toEqual({
      error: { message: 'bad', type: 'invalid_request_error', param: null, code: null },
    });
    expect(apiErrorBodySchema.parse(body)).toEqual(body);
  });

  it('keeps param and code when given', () => {
    const body = apiErrorBody('not_found_error', 'missing', { param: 'model', code: 'x' });
    expect(body.error.param).toBe('model');
    expect(body.error.code).toBe('x');
  });
});
