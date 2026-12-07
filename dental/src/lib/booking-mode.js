/**
 * Decide whether the AI books real appointments ("live") or takes a booking
 * request for the front desk ("request").
 *
 * Source of truth is the office row (DynamoDB OFFICE#<id> PROFILE, migrated from the
 * Supabase businesses columns of the same names; see api/debug/prompt-preview.js and migration 007):
 *   appointment_handling_enabled  boolean  the "appointment scheduling" switch
 *   booking_mode                  'capture' | 'live' | 'callback' | 'none'
 *
 * Dental mapping (no migration needed):
 *   appointment_handling_enabled = true AND booking_mode = 'live'
 *     AND ai_config.dental.nexhealth.location_id is set   -> 'live'  (books in the PMS)
 *   anything else                                          -> 'request' (notes it down)
 *
 * Unlike the Vapi path, "off" never means "refuse appointments": a dental caller
 * asking for a visit always gets a request the team can confirm.
 */
function resolveBookingMode(business = {}, dental = {}) {
  const handling = business.appointment_handling_enabled;
  const mode = business.booking_mode ?? dental.booking_mode; // fixtures may only set the dental key
  const enabled = handling === undefined || handling === null ? mode === 'live' : handling === true;
  const pmsConnected = !!dental?.nexhealth?.location_id;
  return enabled && mode === 'live' && pmsConnected ? 'live' : 'request';
}

module.exports = { resolveBookingMode };
