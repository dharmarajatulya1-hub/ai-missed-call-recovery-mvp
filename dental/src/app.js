/**
 * Wire dependencies. DENTAL_MOCKS=1 runs everything in memory against
 * fixtures (no network, no PHI). Production wiring needs:
 *   RETELL_API_KEY, NEXHEALTH_API_KEY, NEXHEALTH_WEBHOOK_SECRET (NEXHEALTH_KEY_MODE=sandbox for the sandbox key),
 *   office settings: DynamoDB (PHI_BACKEND=dynamodb); SUPABASE_* only for the legacy RDS path,
 *   a pg-compatible `query` for the RDS PHI store (pass via overrides.phiQuery).
 */
const path = require('node:path');
const fs = require('node:fs');
const { createRouter } = require('./router');
const { createMemoryOfficeStore, createSupabaseOfficeStore, createDynamoOfficeStore, officeItem, phoneItem, fixtureToBusiness } = require('./store/office-store');
const { createMemoryPhiStore, createPostgresPhiStore } = require('./store/phi-store');
const { createDynamoPhiStore, DYNAMO_SCHEMA } = require('./store/dynamo-phi-store');
const { createDynamoKv, createMemoryKv } = require('./store/kv');
const { createAwsSinks } = require('./store/aws-sinks');
const { createCampaignStore } = require('./store/campaign-store');
const { createRetellClient } = require('./outbound/runner');
const { createMemorySinks } = require('./store/sinks');
const { MockNexHealth } = require('./nexhealth/mock');
const { createTwilioSender, createMemorySender } = require('./sms/texting');
const { NexHealthClient } = require('./nexhealth/client');
const { handleNexHealthEvent } = require('./router');
const { createLabStore } = require('./store/lab-store');
const { createLabFiles, createMemoryLabFiles } = require('./store/lab-files');
const { createOpsStore } = require('./store/ops-store');
const { createOps } = require('./notify/ops');
const { createPager } = require('./notify/page');
const { createTwilioVoice, createMemoryTwilioVoice } = require('./voice/twilio');
const { createCognitoVerifier } = require('./dashboard/auth');
const { createCognitoAdmin, createMemoryCognitoAdmin } = require('./dashboard/cognito-admin');
const { createResendAlerter } = require('./notify/email');
const { createVerificationStore } = require('./store/verification-store');
const { StediClient, MockStedi } = require('./eligibility/stedi');

/** Local/demo only: every fixture office visible to a "dev" token. Never active in production. */
function devStaff(offices) {
  return offices.map((o, i) => ({ id: '00000000-0000-4000-8000-00000000d0' + String(i).padStart(2, '0'), cognito_sub: 'dev-user',
    email: 'frontdesk@example.com', office_id: o.id, role: 'owner', active: true }));
}

function productionVerifier(env) {
  if (!env.COGNITO_USER_POOL_ID || !env.COGNITO_CLIENT_ID) return null; // dashboard API answers 401 until configured
  return createCognitoVerifier({ region: env.COGNITO_REGION || 'us-east-1', userPoolId: env.COGNITO_USER_POOL_ID, clientId: env.COGNITO_CLIENT_ID });
}

function productionAlerter(env) {
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM || !env.DASHBOARD_URL) return null;
  return createResendAlerter({ apiKey: env.RESEND_API_KEY, from: env.EMAIL_FROM, appUrl: env.DASHBOARD_URL });
}

function loadFixture(name) {
  return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', name), 'utf8'));
}

function createApp(env = process.env, overrides = {}) {
  let deps; let opsKv; let opsPrefix;
  if (env.DENTAL_MOCKS === '1') {
    const offices = loadFixture('offices.json');
    const staff = overrides.staff || devStaff(offices);
    let phi = overrides.phi;
    let officeStore = overrides.officeStore;
    const kv = createMemoryKv(DYNAMO_SCHEMA('svaraa-dental'));
    if (!phi && env.DENTAL_PHI === 'dynamo-memory') {
      // Same DynamoDB store code as production (PHI and office settings), over an in-memory table emulation.
      phi = createDynamoPhiStore({ kv });
      for (const s of staff) phi.addStaff(s);
      if (!officeStore) {
        for (const o of offices) { kv.put('svaraa-dental-items', officeItem(fixtureToBusiness(o))); kv.put('svaraa-dental-items', phoneItem(o.phone, o.id)); }
        officeStore = createDynamoOfficeStore({ kv });
      }
    }
    phi = phi || createMemoryPhiStore({ staff });
    const sinks = { ...createMemorySinks(), ...overrides.sinks };
    opsKv = kv;
    // Booking seed + the fictional insurance-verification schedule (fixtures/verification-seed.json).
    const vseed = loadFixture('verification-seed.json');
    const bseed = loadFixture('nexhealth-seed.json');
    const nex = overrides.nex || new MockNexHealth({
      seed: { ...bseed, patients: [...bseed.patients, ...vseed.patients], relative_appointments: vseed.relative_appointments,
        insurance_coverages: vseed.insurance_coverages, timezone: 'America/New_York', now: overrides.now ? overrides.now().toISOString() : undefined },
      insertionDelayMs: Number(env.MOCK_INSERTION_DELAY_MS || 50),
      failInsertion: env.MOCK_FAIL_INSERTION === '1',
      onWebhook: (evt) => handleNexHealthEvent(evt, deps)
    });
    deps = {
      env, phi, nex, ...sinks,
      officeStore: officeStore || createMemoryOfficeStore(offices),
      verifyToken: overrides.verifyToken || (env.NODE_ENV !== 'production' ? async (t) => (t === 'dev' ? { sub: 'dev-user' } : null) : null),
      cognitoAdmin: overrides.cognitoAdmin || createMemoryCognitoAdmin(),
      waitForInsertionMs: overrides.waitForInsertionMs ?? 2000,
      campaigns: overrides.campaigns || createCampaignStore({ kv }),
      retell: overrides.retell || null,
      now: overrides.now,
      fetchRetellCall: overrides.fetchRetellCall,
      // Insurance verification: fictional 271s offline; set STEDI_API_KEY (a TEST key) to hit Stedi's sandbox instead.
      stedi: overrides.stedi || (env.STEDI_API_KEY ? new StediClient({ apiKey: env.STEDI_API_KEY, baseUrl: env.STEDI_BASE_URL }) : new MockStedi()),
      // 'mock' = offline fixtures; 'test' = a Stedi TEST key (mock members only). Gates the dashboard's sandbox check.
      stediMode: overrides.stediMode || (env.STEDI_API_KEY ? (env.STEDI_KEY_MODE === 'test' ? 'test' : 'unknown') : 'mock'),
      verifications: overrides.verifications || createVerificationStore({ kv: createMemoryKv(DYNAMO_SCHEMA('svaraa-dental')) }),
      sms: overrides.sms || createMemorySender(), // still needs SMS_SENDING=1 + the office switch to "send"
      twilioVoice: overrides.twilioVoice || createMemoryTwilioVoice({ numbers: offices.map((o) => o.phone) }),
      staffSms: overrides.staffSms || createMemorySender() // still needs STAFF_TEXT_ALERTS=1 + the office's numbers
    };
  } else if (env.PHI_BACKEND === 'dynamodb') {
    // AWS pilot: DynamoDB + S3 + SES, all via the SDK bundled in the Lambda runtime.
    const region = env.AWS_REGION || 'us-east-1';
    const kv = overrides.kv || createDynamoKv({ region });
    const prefix = env.DDB_PREFIX || 'svaraa-dental';
    const phi = createDynamoPhiStore({ kv, prefix });
    opsKv = kv; opsPrefix = prefix;
    deps = {
      env, phi,
      // Request-mode offices never touch NexHealth; only build the client when a key exists.
      nex: overrides.nex || (env.NEXHEALTH_API_KEY ? new NexHealthClient({ apiKey: env.NEXHEALTH_API_KEY }) : null),
      // Office settings live in DynamoDB too (no Supabase in the dental product). OFFICE_BACKEND=supabase is the
      // escape hatch for the pre-migration setup only.
      officeStore: overrides.officeStore || (env.OFFICE_BACKEND === 'supabase'
        ? createSupabaseOfficeStore({ url: env.SUPABASE_URL, serviceKey: env.SUPABASE_SERVICE_KEY })
        : createDynamoOfficeStore({ kv, prefix })),
      ...createMemorySinks(), // metrics stay in memory for the pilot; the pager is set below
      alerter: null,
      ...createAwsSinks(env),
      verifyToken: overrides.verifyToken || productionVerifier(env),
      // Settings > Users invites (Cognito, invite-only). Needs AdminGetUser/AdminCreateUser on the pool.
      cognitoAdmin: overrides.cognitoAdmin || (env.COGNITO_USER_POOL_ID ? createCognitoAdmin({ region: env.COGNITO_REGION || region, userPoolId: env.COGNITO_USER_POOL_ID }) : null),
      campaigns: createCampaignStore({ kv, prefix }),
      retell: overrides.retell || (env.RETELL_API_KEY ? createRetellClient({ apiKey: env.RETELL_API_KEY }) : null),
      ...overrides.sinks,
      // Short on purpose: a 201 already means NexHealth has it, so after this the caller hears
      // "sent to the schedule, a text will confirm" instead of waiting in silence.
      waitForInsertionMs: 3000,
      // Insurance verification (src/eligibility). Off until STEDI_API_KEY is set; sheets live in the items table.
      stedi: overrides.stedi || (env.STEDI_API_KEY ? new StediClient({ apiKey: env.STEDI_API_KEY, baseUrl: env.STEDI_BASE_URL }) : null),
      // STEDI_KEY_MODE=test (set by the deploy for a test key) lets admins run Stedi's mock members for a test office.
      stediMode: overrides.stediMode || (env.STEDI_API_KEY && env.STEDI_KEY_MODE === 'test' ? 'test' : (env.STEDI_API_KEY ? 'production' : null)),
      verifications: createVerificationStore({ kv, prefix }),
      // Texting is built but off: no sender unless SMS_SENDING=1 and Twilio creds are set (A2P 10DLC approved; turning it on is a separate, explicit step).
      sms: overrides.sms || (env.SMS_SENDING === '1' ? createTwilioSender({ accountSid: env.TWILIO_ACCOUNT_SID, authToken: env.TWILIO_AUTH_TOKEN, from: env.SMS_FROM }) : null),
      // Pause Ava (src/voice/pause.js). Does nothing until a Svaraa admin sets it up for an office.
      twilioVoice: overrides.twilioVoice || createTwilioVoice({ accountSid: env.TWILIO_ACCOUNT_SID, authToken: env.TWILIO_AUTH_TOKEN }),
      // After-call texts to office staff only (src/sms/staff-alerts.js); independent of SMS_SENDING.
      staffSms: overrides.staffSms || (env.STAFF_TEXT_ALERTS === '1' ? createTwilioSender({ accountSid: env.TWILIO_ACCOUNT_SID, authToken: env.TWILIO_AUTH_TOKEN, from: env.STAFF_ALERT_FROM }) : null)
    };
  } else {
    if (!overrides.phiQuery) throw new Error('Set PHI_BACKEND=dynamodb, or pass overrides.phiQuery (pg pool.query against RDS)');
    deps = {
      env,
      phi: createPostgresPhiStore({ query: overrides.phiQuery }),
      nex: new NexHealthClient({ apiKey: env.NEXHEALTH_API_KEY }),
      officeStore: createSupabaseOfficeStore({ url: env.SUPABASE_URL, serviceKey: env.SUPABASE_SERVICE_KEY }),
      ...createMemorySinks(), // TODO: replace with SMS pager, S3 recordings, Supabase metrics
      alerter: productionAlerter(env),
      verifyToken: overrides.verifyToken || productionVerifier(env),
      ...overrides.sinks,
      waitForInsertionMs: 3000
    };
  }
  // Error alerts, stuck bookings, pause and cleanup state. Not on the legacy Postgres path.
  if (opsKv) {
    deps.labStore = createLabStore({ kv: opsKv, prefix: opsPrefix });
    deps.labFiles = overrides.labFiles || (env.DENTAL_MOCKS === '1' ? createMemoryLabFiles() : createLabFiles(env));
    deps.opsStore = createOpsStore({ kv: opsKv, prefix: opsPrefix });
    deps.ops = createOps({ env, store: deps.opsStore, phi: deps.phi, officeStore: deps.officeStore, alerter: deps.alerter, now: deps.now });
  }
  // Urgent pages reach real phones wherever there is a staff text sender (src/notify/page.js).
  if (!overrides.sinks?.notifier) deps.notifier = createPager(deps);
  return { route: createRouter(deps), deps };
}

module.exports = { createApp };
