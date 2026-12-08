import { describe, expect, it } from 'vitest';
import {
  ALL_TOOLSETS,
  ConfigError,
  buildConfig,
  loadConfig,
  parseToolsets,
} from '../src/config.js';

describe('buildConfig', () => {
  it('applies defaults and strips trailing slashes from baseUrl', () => {
    const cfg = buildConfig({
      apiKey: 'sk_live_test',
      baseUrl: '  https://example.test///  ',
    });

    expect(cfg.apiKey).toBe('sk_live_test');
    expect(cfg.baseUrl).toBe('https://example.test');
    expect(cfg.allowWrite).toBe(false);
    expect(cfg.toolsets).toEqual(new Set(ALL_TOOLSETS));
  });

  it('falls back to the default base URL when blank', () => {
    const cfg = buildConfig({ apiKey: 'sk_live_test', baseUrl: '   ' });
    expect(cfg.baseUrl).toBe('https://api.statuser.cloud');
  });
});

describe('parseToolsets', () => {
  it('returns all toolsets for undefined, empty, or "all"', () => {
    expect(parseToolsets(undefined)).toEqual(new Set(ALL_TOOLSETS));
    expect(parseToolsets('   ')).toEqual(new Set(ALL_TOOLSETS));
    expect(parseToolsets('ALL')).toEqual(new Set(ALL_TOOLSETS));
  });

  it('normalizes whitespace and casing for selected toolsets', () => {
    const parsed = parseToolsets(' Monitors, incidents , STATUS-PAGES ');
    expect(parsed).toEqual(new Set(['monitors', 'incidents', 'status-pages']));
  });

  it('throws ConfigError naming the source when given an unknown toolset', () => {
    expect(() => parseToolsets('monitors,bogus', 'toolsets query')).toThrow(
      ConfigError,
    );
    expect(() => parseToolsets('monitors,bogus', 'toolsets query')).toThrow(
      /toolsets query contains unknown toolsets: bogus/,
    );
  });
});

describe('loadConfig', () => {
  it('requires STATUSER_API_KEY', () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({ STATUSER_API_KEY: '   ' })).toThrow(
      /STATUSER_API_KEY is not set/,
    );
  });

  it('parses boolean write flags and custom base URL', () => {
    for (const truthy of ['1', 'true', 'YES', 'on']) {
      const cfg = loadConfig({
        STATUSER_API_KEY: '  sk_live_abc  ',
        STATUSER_API_URL: 'http://127.0.0.1:3000/',
        STATUSER_ALLOW_WRITE: truthy,
        STATUSER_TOOLSETS: 'account,monitors',
      });
      expect(cfg.apiKey).toBe('sk_live_abc');
      expect(cfg.baseUrl).toBe('http://127.0.0.1:3000');
      expect(cfg.allowWrite).toBe(true);
      expect(cfg.toolsets).toEqual(new Set(['account', 'monitors']));
    }

    const disabled = loadConfig({
      STATUSER_API_KEY: 'sk_live_abc',
      STATUSER_ALLOW_WRITE: '0',
    });
    expect(disabled.allowWrite).toBe(false);
  });
});
