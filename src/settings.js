// Use the same defaults for missing, deleted and malformed sync values.
globalThis.ADMSettings = (raw = {}) => ({
  enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
  mode: raw.mode === 'always' ? 'always' : 'system',
  disabledSites: Array.isArray(raw.disabledSites)
    ? raw.disabledSites.filter(host => typeof host === 'string' && host.length > 0)
    : [],
});
