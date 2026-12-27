/** Half away from zero.
 * @param {number} x
 * @returns {number} */
function round(x) {
  return Math.sign(x) * Math.round(Math.abs(x));
}
module.exports = { round };
