# Command-line programs, in any two languages

REWA runs the original program and the port on the same cases. It compares exit code, stdout, stderr and changed files.

1. Write `rewa.app.json` next to both programs:

   ```json
   {
     "schema": "rewa.app/1",
     "source": { "run": ["node", "cli.mjs"] },
     "candidate": { "build": ["go", "build", "-C", "port", "-o", "cli.exe", "."], "run": ["./port/cli.exe"] },
     "fresh": [],
     "cases": "cases.jsonl"
   }
   ```

   `fresh` names the folders each run starts from. Files that a program changes there are compared.
2. Write one case per line in `cases.jsonl`. Take them from the original's tests and cover every option and every error:

   ```json
   {"name": "sum", "args": ["add", "1", "2"], "stdin": ""}
   ```

3. Build the port once and compare every case. The first run also records the original:

   ```sh
   rewa app replay --config rewa.app.json
   ```

   REWA also makes more cases from yours: an empty value, an option twice, a missing file, input without a last line end. A name such as `sum+12` is one of them. Look at it with both answers:

   ```sh
   rewa app replay --config rewa.app.json --case sum+12
   ```

4. Repair every failed case, then repeat step 3 once. An error message counts in these extra cases only when a recorded case has it, so record one case for each message. Only a person may leave out a kind, with `"ignore": {"extra": ["<kind>"]}`.

Exit codes: 0 passed, 1 a case differs, 3 something could not be compared. When a value such as a date changes on each run, name a normalizer in `normalize`. After a change to the original, run `rewa app record --config rewa.app.json`.

A pass prints a receipt. Another person replays it with `rewa app verify --receipt <receipt>`. The MCP tool `compare` does step 3 with `config`. `rewa measure --config rewa.app.json` compares time, memory and size.
