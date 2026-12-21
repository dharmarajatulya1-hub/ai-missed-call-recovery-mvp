/** A demo office on NexHealth's sandbox: no real schedule behind it. Needs both the office flag and a sandbox key. */
function isSandbox(office, env = {}) {
  return office?.dental?.nexhealth?.sandbox === true && env.NEXHEALTH_KEY_MODE === 'sandbox';
}
module.exports = { isSandbox };
