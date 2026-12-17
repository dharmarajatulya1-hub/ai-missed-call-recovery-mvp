/**
 * A call the analysis tagged as spam or a robocall, with nothing the team needs to act on.
 * Staff alerts (email, text) and the missed-call text-back skip these.
 * Never skips an urgent call or one with an open follow-up: a real patient need always alerts.
 */
function isSpamCall(c) {
  return !!c && c.intent === 'spam' && !c.emergency_tier && c.follow_up_status !== 'open';
}

module.exports = { isSpamCall };
