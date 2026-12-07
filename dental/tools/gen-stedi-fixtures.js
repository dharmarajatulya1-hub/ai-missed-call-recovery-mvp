// Writes fictional X12 271 fixtures to fixtures/stedi/ (no real people). node tools/gen-stedi-fixtures.js
const fs = require('node:fs'); const path = require('node:path');
const pad = (s, n) => String(s).padEnd(n).slice(0, n);
function isa(ctl) {
  const s = ['ISA', '00', pad('', 10), '00', pad('', 10), 'ZZ', pad('MOCKPAYER', 15), 'ZZ', pad('SVARAA', 15), '270101', '1200', '^', '00501', String(ctl).padStart(9, '0'), '0', 'T', ':'].join('*') + '~';
  if (s.length !== 106) throw new Error('ISA length ' + s.length);
  return s;
}
function doc(ctl, body) {
  const segs = ['ST*271*0001*005010X279A1', 'BHT*0022*11*0001*20270101*1200', ...body];
  return isa(ctl) + 'GS*HB*MOCK*SVARAA*20270101*1200*1*X*005010X279A1~' + segs.join('~') + `~SE*${segs.length + 1}*0001~GE*1*1~IEA*1*${String(ctl).padStart(9, '0')}~`;
}
const head = (payer, payerId, last, first, member, dob, group) => [
  'HL*1**20*1', `NM1*PR*2*${payer}*****PI*${payerId}`, 'HL*2*1*21*1', 'NM1*1P*2*SVARAA TEST OFFICE*****XX*1999999984',
  'HL*3*2*22*0', 'TRN*2*TEST-1*9SVARAA', `NM1*IL*1*${last}*${first}****MI*${member}`, ...(group ? [`REF*6P*${group}*ACME WIDGETS`] : []), `DMG*D8*${dob}`, 'DTP*346*D8*20260101'
];
const files = {
  // Full PPO breakdown with frequencies, history and free-text limits.
  'full-ppo.x12': doc(1, [
    ...head('EXAMPLE DENTAL PPO', '10134', 'SAMPLE', 'JORDAN', 'SVTEST0001', '19880412', '55501'),
    'EB*1*IND*35**EXAMPLE DENTAL PPO', 'EB*C*IND*35***23*50*****Y', 'EB*C*IND*35***29*0*****Y', 'EB*C*FAM*35***23*150*****Y',
    'EB*F*IND*35***23*1500*****Y', 'EB*F*IND*35***29*1120*****Y',
    'EB*A*IND*41*****0*****Y', 'EB*A*IND*23*****0*****Y', 'EB*A*IND*25*****.2*****Y', 'EB*A*IND*26*****.2*****Y', 'EB*A*IND*24*****.2*****Y',
    'EB*A*IND*40*****.2*****Y', 'EB*A*IND*36*****.5*****Y', 'EB*A*IND*39*****.5*****Y', 'EB*A*IND*38*****.5*****Y',
    'EB*F*IND*38***32*1500*****Y', 'EB*F*IND*38***33*1500*****Y',
    'EB*F*IND*41*********Y*AD:D1110', 'HSD*VS*2***23', 'DTP*304*D8*20260603',
    'EB*F*IND*23*********Y*AD:D0274', 'HSD*VS*1***34*12',
    'EB*F*IND*23*********Y*AD:D0210', 'HSD*VS*1***21*5', 'DTP*304*D8*20230210',
    'EB*F*IND*41******S7*14**Y*AD:D1206',
    'EB*F*IND*36*********Y*AD:D2740', 'HSD*VS*1***21*5', 'MSG*MISSING TOOTH CLAUSE APPLIES', 'MSG*POSTERIOR COMPOSITES PAID AT AMALGAM RATE'
  ]),
  // Active, but only a general percentage: no maximum, no categories.
  'thin.x12': doc(2, [
    ...head('EXAMPLE CARE DENTAL', '62308D', 'TESTER', 'RILEY', 'SVTEST0002', '19910923', ''),
    'EB*1*IND*35', 'EB*A*IND*35*****.2', 'MSG*BENEFITS SUBJECT TO PLAN PROVISIONS'
  ]),
  // Coverage ended.
  'inactive.x12': doc(3, [
    ...head('EXAMPLE HEALTH DENTAL', '60054', 'PLACEHOLDER', 'CASEY', 'SVTEST0003', '19750105', '77001'),
    'EB*6*IND*35', 'DTP*357*D8*20260930'
  ]),
  // Payer rejects: invalid member ID.
  'error.x12': doc(4, [
    'HL*1**20*1', 'NM1*PR*2*EXAMPLE UNITED DENTAL*****PI*52133', 'HL*2*1*21*1', 'NM1*1P*2*SVARAA TEST OFFICE*****XX*1999999984',
    'HL*3*2*22*0', 'NM1*IL*1*DOE*MORGAN****MI*SVTEST0004', 'AAA*N**72*C'
  ]),
  // Dependent child on a parent's plan, with other insurance (COB) flagged.
  'dependent-cob.x12': doc(5, [
    ...head('EXAMPLE DENTAL PPO', '64246', 'EXAMPLE', 'TAYLOR', 'SVTEST0005', '19800220', '88002'),
    'HL*4*3*23*0', 'NM1*03*1*EXAMPLE*AVERY', 'DMG*D8*20150611',
    'EB*1*IND*35', 'EB*F*IND*35***23*1000', 'EB*F*IND*35***29*1000', 'EB*A*IND*41*****0', 'EB*A*IND*25*****.3', 'EB*A*IND*36*****.6',
    'EB*R**35', 'MSG*OTHER DENTAL COVERAGE ON FILE', 'EB*F*IND*41*********Y*AD:D1120', 'HSD*VS*2***23', 'MSG*12 MONTH WAITING PERIOD FOR MAJOR SERVICES'
  ])
};
const dir = path.join(__dirname, '..', 'fixtures', 'stedi');
fs.mkdirSync(dir, { recursive: true });
for (const [f, x] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), x + '\n');
console.log('wrote', Object.keys(files).length, 'fixtures');
