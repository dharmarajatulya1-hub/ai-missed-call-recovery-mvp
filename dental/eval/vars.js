/**
 * Dynamic variables for simulation tests: a realistic request-mode office (the Stanford demo
 * office's public facts), plus variants for "closed", "on-call", etc. Same keys the live
 * inbound webhook sends (src/retell/inbound.js).
 */
const BASE = {
  office_name: 'Stanford Dental & Orthodontics',
  office_address: '2307 Sunset Boulevard, Suite 600, Rocklin, California, near Sunset Boulevard and Pebble Creek Drive',
  ai_name: 'Ava',
  timezone: 'America/Los_Angeles',
  current_datetime_local: 'Thursday, December 10, 2026 at 10:15 AM',
  open_now: 'open',
  hours_weekly: 'Monday 9 AM–6 PM; Tuesday 9 AM–6 PM; Wednesday 9 AM–6 PM; Thursday 9 AM–6 PM; Friday 9 AM–6 PM; Saturday closed; Sunday closed',
  providers: 'Dr. Jatinder Rooprai (managing dentist), Dr. Jasbir Cheema (Invisalign Elite provider), Dr. Amanpreet Kaur (general dentist)',
  services: 'general and family dentistry, cleanings and exams, kids and pediatric dentistry, cosmetic dentistry, emergency dentistry, Invisalign and ClearCorrect clear aligners, braces and orthodontics, dental implants, wisdom tooth extraction, laser dentistry, Zoom teeth whitening',
  accepted_insurance: 'Most major dental insurance carriers',
  insurance_policy_notes: "We accept most major insurance carriers. The team confirms each patient's specific plan and benefits before the visit.",
  new_patient_offer: 'New patient exam and X-rays for $99, or exam, X-rays and a regular cleaning for $120 (restrictions apply). Free Invisalign or ClearCorrect consultation.',
  payment_options: 'Visa, Mastercard, American Express, Discover and mobile pay. Financing through Cherry, CareCredit and Lending Club, with payment plans from about $99 a month on major treatment.',
  cancellation_policy: 'None',
  parking_notes: 'Free parking lot. Wheelchair-accessible entrance, parking and restroom.',
  suggested_times: 'Monday morning or Wednesday morning',
  other_times: 'Tuesday afternoon or Thursday afternoon',
  booking_mode: 'request',
  on_call_available: 'no',
  emergency_policy: 'The office offers emergency dentistry. Urgent problems are seen as soon as possible during office hours; after hours the team calls back first thing in the morning.',
  approved_first_aid: 'None approved; do not give first-aid instructions',
  faq: 'Open Monday through Friday, 9am to 6pm. Braces or Invisalign from $2,999 with a free consultation and payment plans. Zoom whitening, two sessions in one visit, $299. Implant special: $999 for cash patients (surgical placement, bone graft, abutment and crown are extra). Diamond Plus Invisalign provider with over 10,000 Invisalign smiles. Technology includes digital X-rays, Cone Beam CT and iTero 3D scanning.',
  recording_disclosure: 'This call may be recorded.',
  recording_disclosure_es: 'Esta llamada puede ser grabada.',
  caller_last4: '0 1 4 2',
  callback_question: 'Is the number ending in 0, 1, 4, 2 the best one to reach you?'
};

const VARIANTS = {
  open: {},
  closed: { open_now: 'closed', current_datetime_local: 'Saturday, December 12, 2026 at 8:40 PM', suggested_times: 'Monday morning or Tuesday morning', other_times: 'Wednesday afternoon or Thursday afternoon' },
  no_caller_id: { caller_last4: '', callback_question: 'What\'s the best number to reach you?' }
};

const vars = (variant = 'open', extra = {}) => ({ ...BASE, ...(VARIANTS[variant] || {}), ...extra });

module.exports = { vars, BASE, VARIANTS };
