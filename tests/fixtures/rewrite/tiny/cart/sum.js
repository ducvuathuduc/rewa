const { round } = require("../money/round");

/** @param {number[]} values */
exports.total = (values) => round(values.reduce((sum, value) => sum + value, 0));
/** @param {number} amount */
exports.label = (amount) => `Total: ${round(amount)}`;
/** @param {number[]} values @param {(value: number) => void} show */
exports.each = (values, show) => values.map(round).forEach(show);
