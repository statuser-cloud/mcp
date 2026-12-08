import { describe, expect, it } from 'vitest';
import {
  StatuserApiError,
  WriteNotAllowedError,
  formatUnknownError,
} from '../src/errors.js';

describe('StatuserApiError', () => {
  it('formats status, error code, message, and meta cleanly', () => {
    const err = new StatuserApiError(422, 'Validation failed', 'bad_input', {
      field: 'host',
    });
    expect(err.toToolMessage()).toBe(
      'Statuser API 422(bad_input): Validation failed\nmeta: {"field":"host"}',
    );
  });

  it('omits error code and empty meta when absent', () => {
    const err = new StatuserApiError(500, 'Internal error', undefined, {});
    expect(err.toToolMessage()).toBe('Statuser API 500: Internal error');
  });
});

describe('WriteNotAllowedError', () => {
  it('tells stdio users about STATUSER_ALLOW_WRITE and http users about confirm', () => {
    const stdioErr = new WriteNotAllowedError('delete_monitor', 'stdio');
    expect(stdioErr.message).toContain('STATUSER_ALLOW_WRITE=1');
    expect(stdioErr.message).toContain('{ confirm: true }');

    const httpErr = new WriteNotAllowedError('delete_monitor', 'http');
    expect(httpErr.message).not.toContain('STATUSER_ALLOW_WRITE');
    expect(httpErr.message).toContain('{ confirm: true }');
  });
});

describe('formatUnknownError', () => {
  it('handles StatuserApiError, Error instances, and primitives', () => {
    expect(
      formatUnknownError(new StatuserApiError(404, 'Not found', 'not_found')),
    ).toBe('Statuser API 404(not_found): Not found');
    expect(formatUnknownError(new TypeError('bad arg'))).toBe(
      'TypeError: bad arg',
    );
    expect(formatUnknownError('plain string')).toBe('plain string');
  });
});
