/**
 * Wire dependencies. DENTAL_MOCKS=1 runs everything in memory against
 * fixtures (no network, no PHI). Production wiring needs:
 *   RETELL_API_KEY, NEXHEALTH_API_KEY, NEXHEALTH_WEBHOOK_TOKEN,
 *   SUPABASE_URL, SUPABASE_SERVICE_KEY (office settings only),
 *   a pg-compatible `query` for the RDS PHI store (pass via overrides.phiQuery).
 */
const path = require('node:path');
const fs = require('node:fs');
const { createRouter } = require('./router');
const { createMemoryOfficeStore, createSupabaseOfficeStore } = require('./store/office-store');
const { createMemoryPhiStore, createPostgresPhiStore } = require('./store/phi-store');
const { createMemorySinks } = require('./store/sinks');
const { MockNexHealth } = require('./nexhealth/mock');
const { NexHealthClient } = require('./nexhealth/client');
const { handleNexHealthEvent } = require('./router');

function loadFixture(name) {
  return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', name), 'utf8'));
}

function createApp(env = process.env, overrides = {}) {
  let deps;
  if (env.DENTAL_MOCKS === '1') {
    const phi = overrides.phi || createMemoryPhiStore();
    const sinks = createMemorySinks();
    const nex = overrides.nex || new MockNexHealth({
      seed: loadFixture('nexhealth-seed.json'),
      insertionDelayMs: Number(env.MOCK_INSERTION_DELAY_MS || 50),
      failInsertion: env.MOCK_FAIL_INSERTION === '1',
      onWebhook: (evt) => handleNexHealthEvent(evt, { phi })
    });
    deps = {
      env, phi, nex, ...sinks,
      officeStore: overrides.officeStore || createMemoryOfficeStore(loadFixture('offices.json')),
      waitForInsertionMs: overrides.waitForInsertionMs ?? 2000,
      now: overrides.now
    };
  } else {
    if (!overrides.phiQuery) throw new Error('Production needs overrides.phiQuery (pg pool.query against RDS)');
    deps = {
      env,
      phi: createPostgresPhiStore({ query: overrides.phiQuery }),
      nex: new NexHealthClient({ apiKey: env.NEXHEALTH_API_KEY }),
      officeStore: createSupabaseOfficeStore({ url: env.SUPABASE_URL, serviceKey: env.SUPABASE_SERVICE_KEY }),
      ...createMemorySinks(), // TODO: replace with SMS pager, S3 recordings, Supabase metrics
      ...overrides.sinks,
      waitForInsertionMs: 6000
    };
  }
  return { route: createRouter(deps), deps };
}

module.exports = { createApp };
