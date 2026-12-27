/** A gateway, a price service, a C library, a stock program and a COBOL batch around one database. */
export const FIVE: Record<string, string> = {
  "gateway/package.json": '{"name":"gateway","dependencies":{"express":"4"}}',
  "gateway/src/server.ts": 'import express from "express";\nimport { appendFileSync } from "node:fs";\nconst PRICING = process.env.PRICING_URL ?? "http://localhost:5000";\nconst app = express();\napp.get("/total", async (req, res) => {\n  const answer = await fetch(`${PRICING}/quote?sku=${req.query.sku}`);\n  appendFileSync("orders.jsonl", JSON.stringify(req.query) + "\\n");\n  res.json(await answer.json());\n});\napp.listen(3000);\n',
  "pricing/requirements.txt": "flask\n",
  "pricing/app.py": 'from flask import Flask\nfrom native import rounded\napp = Flask(__name__)\n\n@app.route("/quote")\ndef quote():\n    return {"price": rounded(1.005)}\n',
  "pricing/native.py": 'import ctypes\nlib = ctypes.CDLL("./libround.so")\n\ndef rounded(x):\n    return lib.round_half(ctypes.c_double(x))\n',
  "native/round.h": "double round_half(double x);\n",
  "native/round.c": '#include "round.h"\n\ndouble round_half(double x) {\n  return (long)(x * 100 + 0.5) / 100.0;\n}\n',
  "stock/go.mod": "module stock\n",
  "stock/main.go": 'package main\n\nimport "os"\n\nfunc main() {\n\tf, _ := os.Open("../orders.jsonl")\n\tdefer f.Close()\n}\n',
  "batch/CLOSE.cbl": "       IDENTIFICATION DIVISION.\n       PROGRAM-ID. CLOSE-DAY.\n       PROCEDURE DIVISION.\n           CALL 'ROUNDUP' USING WS-SUM.\n           EXEC SQL SELECT TOTAL INTO :WS-SUM FROM ORDERS END-EXEC.\n           STOP RUN.\n",
  "batch/ROUNDUP.cbl": "       IDENTIFICATION DIVISION.\n       PROGRAM-ID. ROUNDUP.\n",
  "batch/CLOSE.jcl": "//CLOSE JOB\n//STEP1 EXEC PGM=CLOSE-DAY\n",
  "batch/nightly.sh": "#!/bin/sh\npython ../pricing/app.py --close && psql -f ../db/close.sql\n",
  "db/schema.sql": "CREATE TABLE orders (total NUMERIC);\n",
  "db/close.sql": "DELETE FROM orders;\n",
  "docker-compose.yml": "services:\n  gateway:\n    build: ./gateway\n    environment:\n      PRICING_URL: http://pricing:5000\n  pricing:\n    build: ./pricing\n",
};
