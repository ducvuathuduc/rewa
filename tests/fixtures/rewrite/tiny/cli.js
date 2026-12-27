const { total, label } = require("./cart/sum");

console.log(label(total(process.argv.slice(2).map(Number))));
