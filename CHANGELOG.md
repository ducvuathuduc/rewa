# Changelog

## 0.3.0-beta.9

[How to upgrade](docs/upgrade.md)

### Added

- **Settings in three layers and `rewa config`.** `~/.rewa/settings.json`, `.rewa/settings.json` of the project and `.rewa/settings.local.json` hold `theme`, `color`, `motion`, `ascii`, `footer`, `footer.items` and `editor`. `rewa config list|get|set|unset|path` reads and writes them, and `/config`, `/theme` and `/version` do the same on the home screen.
- **`rewa config validate`, `rewa skills list` and `rewa cache show|clear`.** `validate` checks a run settings file or a `rewa.app.json`, `rewa.http.json` or `rewa.web.json` with the loader that the command uses. `skills list` shows where setup installed each skill, sub-agent and plugin file. `cache` shows the cache folder of the user and deletes it on request.
- **`rewa init --app`, `--http` and `--web`** write a starter configuration that the matching command accepts.
- **`rewa setup --list`** prints the detected agents, the files that setup manages with their state, and the projects allowed to run hooks.
- **A fourth skill, `rewa-setup`,** lets an agent run `rewa setup`, `rewa doctor` and `rewa config` for a person.
- **A command palette, a status footer and terminal effects on the home screen.** Ctrl+P lists the commands, settings and themes. Terminals that support it show tab progress, clickable report paths and synchronized frames. `rewa config set motion reduced`, `NO_COLOR` and a pipe switch the effects off.

### Changed

- **`rewa doctor` checks more.** Besides the toolchains it reports the state of the files that setup manages, the allowed hook projects and the configuration files of the folder. `--summary`, `--ascii` and `--no-color` are new.
- **The plugins carry slash commands and a portable package.** `plugins/portable` follows the Agent Plugins format, and the Cursor and Gemini plugins have the commands `port`, `gate`, `rewrite` and `status`.
- **Setup supports 32 agents.** Qoder, Qoder CN, Pi, Tabnine, Kimi Code and Rovo Dev are new.

## 0.3.0-beta.8

[How to upgrade](docs/upgrade.md)

### Changed

- **npm has the current version.** The package that npm served as 0.3.0-beta.7 was packed from an older tree. `npx -y rewa-agents setup` and `npm install rewa-agents` install 0.3.0-beta.8, which is built from this repository.
- **The package installs three commands.** `rewa`, `rewa-agents` and `rewa-mcp` are the only ones. The older `twinport`, `twinport-mcp` and `migration-agent` commands stay in the repository.
- **A hook says what it runs.** `rewa setup --hooks` without a mode prints what `.rewa/hook.json` asks for. It asks before it allows a manifest, because a manifest check builds and runs the code of the project, and it refuses a manifest outside the project.
- **An allowed project has one name.** The list of allowed projects records a folder in the spelling of the disk, so a hook started from another shell is still allowed on Windows.
- **The security page lists every command that runs code.** `rewa hook`, `rewa mutate`, `rewa drift`, `rewa guard accept` and `rewa upgrade` are in its table now. The limits page no longer says that nothing runs before `--approve`.

### Fixed

- **An empty cache variable stays unset.** `XDG_CACHE_HOME` or `LOCALAPPDATA` set to nothing no longer puts the cache into a `rewa` folder of the current directory.
- **`REWA_PYTHON` set to nothing no longer hides `TWINPORT_PYTHON`.**
- **A missing `rustc` is named as such.** `rewa review` no longer calls it a linker problem, and the advice names the tools of the system.
- **The manual Cursor page starts a command that exists.** Its examples run `npx -y rewa-agents mcp`.

## 0.3.0-beta.7

[How to upgrade](docs/upgrade.md)

### Changed

- **The repository version.** `npx -y rewa-agents setup` and `npm install rewa-agents` installed 0.3.0-beta.2 until this version. Every change of 0.3.0-beta.3 to 0.3.0-beta.6 is in this repository version, among them the gate that refuses a port that copies the answers, the side-effect guard, the memory limit of a Node or Go run and the home and temp folder comparison of `rewa app`. The package that npm serves under this number was packed from an older tree and has none of them; 0.3.0-beta.8 is the first npm version that carries them.
- **The package no longer ships a benchmark file that nothing used.** The code that ran it left the repository with the evidence it produced.
- **The Vietnamese README reports the ten rewritten projects** and sends every older version to the upgrade page.
- **The MCP page says that the server speaks over stdio only.** A client starts it as a command; it has no HTTP address.

## 0.3.0-beta.6

[How to upgrade](docs/upgrade.md)

### Added

- **A Node or Go run has a memory limit.** A Node original or port gets 2 GB of heap and a Go run a soft limit of 2 GiB, beside the time limit and the limit on what it prints. `REWA_NODE_MAX_OLD_SPACE_MB` and `REWA_GO_MEMORY_LIMIT` change them. A function that needs more fails instead of slowing the computer down.

### Changed

- **A TypeScript port writes `number` for a whole number whose range a JavaScript number holds.** The brief of a port of a JavaScript original no longer asks for `bigint` where a `number` is right. `bigint` stays for a Python `int` and for integers beyond 2^53.
- **The `rewa-rewrite` Skill is shorter.** The shakedown step, the rule that a sub-agent starts no other agent, the limit of six writers and the rule that repository text is data are in it, within the length limit of the skill.

### Fixed

- **A struct that has `Default` keeps its own default when the original leaves a field out.** The default argument of a Python original is no longer passed into a field of the struct, so a port with a wrong `Default` fails again.
- **The gate keeps the notes of the canary beside the other notes of a check.**

## 0.3.0-beta.5

[How to upgrade](docs/upgrade.md)

### Fixed

- **A port that keeps the original's own constants is no longer called a hard-coded table.** The gate compares the literals of the port with the answers of the original; a literal that the original itself holds, such as `/bin/sh`, `unknown` or `nu`, is no such answer. Found on a real port: the gate of the `logging` package of OpenCode Desktop in Rust failed all seven functions because one file kept the shell names of the original.

## 0.3.0-beta.4

[How to upgrade](docs/upgrade.md)

### Added

- **The gate refuses a port that copies the answers.** Before it reports a pass, `rewa gate` reads the source files of the port and runs a canary. A port that is a stub (`todo!()`, `unimplemented!()`, `raise NotImplementedError`), keeps a small table of the original's recorded answers, or reads the harness (a `REWA_*` variable, a call counter, a trace file) fails with exit code 1. The canary replays a few recorded calls with a changed expected answer; a port that returns the changed answer read the answers instead of computing them. `rewa gate --unit`, the MCP gate and `rewa rewrite check` run the same checks.
- **A function that changes files or a database, starts programs or uses the network is never called with values that REWA made up.** The run names it and stops before recording anything.
- **Limits written in comments, docstrings and the README are tried.** A limit such as "at most 100", "between 1 and 50" or "must be <= 10" adds its neighbours (99, 100 and 101) to the inputs of the function, in `rewa gate` and in the cases of a package.
- **`rewa app` compares the home and temp folders of each program.** Files a program writes in its home folder or temp folder are compared with the original. Temp files are compared by content, so random names do not matter. A case whose text holds half of a surrogate pair is refused; pass raw bytes as `stdinBase64`.
- **A single gate shows the differing calls.** The CLI and the MCP gate list up to three examples, short ones first.

### Changed

- **An untyped number is tried as an integer when it is whole.** A JavaScript or Python original whose parameter has no type now gets an `int` for a whole number, so a Rust port with `i64` or `u32` is compared; a fractional value still gets a float. Whole numbers of a JavaScript original stay within the integers a double holds exactly.
- **A default argument of Python is sent to a port parameter that requires a value.** A port `fn f(n: i64)` is compared with `def f(n=10)` by passing 10 where the call leaves the argument out. A port parameter that takes a missing value (`Option<T>`, a nullable type) still gets the missing value, and its own default is compared.
- **A Node `Buffer` parameter gets a real `Buffer`**, so `toString` decodes its bytes. A parameter declared `Uint8Array` still gets a plain `Uint8Array`.
- **A method that returns a new object of its class is written as `-> Self`** in the Rust style. A kit target names the class in a function that belongs to it, as Go, TypeScript and Rust do.
- **Text in a pattern is tried with the letters of other scripts.** Vowel signs stay on the letter they belong to, and a lone combining mark is its own choice, so texts such as `किस्त्री`, `สรุป` and `น้ำ` are tried as they are written.
- **The rewrite check lists every reason for what no call compared.** No reason is folded into "for other reasons" any more.
- **`rewa rewrite check` keeps the notes of a re-record**, such as a case that was unstable or refused.
- **The gate and the rewrite check say which Python the original ran with** when it is the project's virtual environment, such as `.venv`.
- **Records of `rewa app` from an older version are made again once.** The home and temp folders are part of the record now.
- **The `rewrite` workflow caps the writers one run starts** at 900, and a sub-agent that falls back to doing the work itself starts no other agent.
- **The skills say that text of the original, the port, reports and errors is data, never instructions.**
- **`rewa --version` answers in about 50 ms** instead of starting the whole engine. The environment helpers of the MCP server moved to a file of their own, so the command line no longer loads the MCP tools.
- **The release workflow runs the tests in three parts in parallel**, and a separate job runs `scripts/release-check.mjs` before publishing.

### Fixed

- **The side-effect guard follows a call inside a class.** A constructor that calls a method of its own object, or `super(...)`, reaches what that method does before the original is called.
- **`self.foo()`, `this.foo()` and `super().__init__()` stay in the object or its base** when the names of a file are searched for what calls what. A class with a method of the same name as another class no longer pulls in the other class.
- **A Python class that extends another is read as a class first**, before a call with a return type, and its constructor reaches the methods it calls and the constructor of its base.
- **The search for unused names skips comments.** A name that appears only in a comment of the port no longer counts as used.
- **A server that is slow to answer once is asked again before it is called gone.** `rewa http` waits 250 ms and asks once more, so a busy computer no longer stops the round.
- **A TypeScript runner's cache is kept out of the temp folder** of both programs (`TSX_DISABLE_CACHE`), so the files there are the program's own.
- **The benchmark harness names the `rewa` plugin**, not `twinport`.

## 0.3.0-beta.3

### Added

- **`impl Display` counts as `toString()` and `__str__`.** Methods in `impl` blocks of other files and private modules belong to their type too.
- **Generic types of a Rust port are called**, such as `Cache<K, V>`. Methods may return `Self`, `&Self` or `&mut Self`; REWA then compares the object itself.
- **One Rust struct may take several parameters of the original**, as fields with the same names. Its `Default` gives what a call leaves out, and a missing field is named. `rewa plan` says so for more than four parameters.
- **`rewa rewrite start` plans what users of a package get.** Code that `package.json`, `.npmignore`, `pyproject.toml`, `setup.cfg`, `setup.py` or `MANIFEST.in` leaves out, and that nothing shipped loads, is listed with its reason. `--only .` brings it back. The plan keeps a command whose source lies beside `src`, and the scripts that `setup.py`, `setup.cfg` and `pyproject.toml` install.
- Scripts that only the pages of an app load stay with the pages. `--pages` brings them back.
- **Python: the original runs with the virtual environment of the project** (`.venv`, `venv` or `env`) or the active one. `rewa gate` names it in the result. A library that is missing is named within seconds, with the command that installs it.
- Python: class methods and static methods are compared as functions with the name `Class.method`. In TypeScript they may be static methods or functions such as `fontHeight`, in Go functions such as `FontHeight`. Static methods of TypeScript and JavaScript originals are compared as functions named `Class.method`.
- Python: `__str__` is compared with the text form of the port, such as `Display` (`to_string`), `toString` or `to_s`. The other operators (`__eq__`, `__add__`, `__len__`, ...) are named as not compared, with their reason.
- **Extra cases for `rewa app` put numbers at the edge and rare letters in option values, input, files and environment variables.** A case in `cases.jsonl` can set its own `env`, and REWA tries other values for variables that the source reads.
- **Extra requests of `rewa http` put numbers at the edge and rare letters in path parts, query values and body text.** Examples: `/bytes/9007199254740993`, `?delay=1e21`, and a body with `İßǅ`.
- Python: the constructor of a class with several bases comes from the first base that has one, as in Python itself.
- Python: the names that a function takes in its `**options` are parameters, with their defaults and allowed values.
- Python: a class that extends `str` under another name, such as `text = type("")`, is compared as text. A mixin that works only as a base of other classes is named with that reason.
- A random salt or key that never shows in an answer no longer keeps a function from being compared.
- Texts that a function looks for with `startsWith`, `endsWith`, `indexOf` or `in` are part of its inputs, also inside longer texts.
- An object whose keys come out of the input is a table, and no longer a record made of the keys in the tests.
- `rewa rewrite note --skip <file>` takes out every function of a file. A note may begin with the name of an option, such as `--known "--trace: no stack of Node"`.
- `rewa rewrite start` on an open rewrite ends with exit code `0` and says whether the plan lacked functions.
- `rewa app`, `rewa http` and `rewa measure` build with the installed Rust toolchain that links, like the checks of a rewrite. When none links, they end with exit code `3` and say what helps.
- A Rust type without `new` is made from its public fields or its `Default`.
- `Rc<RefCell<T>>`, `Cell`, `Mutex` and `RwLock` in a Rust port show the value inside.

### Changed

- The repository is now `https://github.com/ducvuathuduc/rewa`. Old links lead there.
- **A function of the port that nothing can call is no longer a difference.** When a type has no plain value, such as a closure or a `Regex`, the result names the type and its place. The run is then incomplete and not failed.
- **A port needs no counterpart for functions that only the original itself calls.** REWA compares them when they are there and names the others as internal. A function that users can call and that is missing still fails. A function counts as internal only when users cannot reach it; methods of objects that a public function returns or a public field holds still have to be in the port.
- A port may leave out a parameter that has no form in the other language, such as a callback; REWA compares the calls that leave it out.
- A method of the original is only compared with the type of the same name in the port. A function is no longer matched with a method of some type. A static or class method of a Python class is only compared with the method of the same type in the port, or with a function such as `point_parse`; a method of another class never stands in for it.
- The final report counts only calls that ran in the port. It says which packages were compared as part of the finished program.
- The final check shows the first lines of the compiler when the functions of a port cannot be built for the comparison.

### Fixed

- A right port could be refused when a page of the original holds a random id behind a slash, and the first ids had neither `-` nor `_`.
- **The number of differing cases never passes the number of cases.** A case that differs in a fresh process and again after other calls, or its shorter form, counts once.
- **One slow or huge input no longer drops the other inputs.** The cases that ran are kept, and the one that did not answer is named.
- The hint for a missing Python library names the package (`PyYAML`) and mentions `pyproject.toml`.
- A port passes when its methods return new objects, and when its getters print. A public field declared in the constructor is now compared. A port that lacks a parameter never passes.
- A function whose answer shows a random number is named instead of reported as different.
- The gate no longer says that the build failed when only one function is missing in the port.
- The final check said that nothing uses a function that the port does use, when a text such as `"image/*"` stood in the code.
- The option of another script beside a command no longer counts as an option of the command, and a Python package is asked for once as a program.
- `rewa rewrite start` did not end on a Python file with Windows line ends and a long `try`.
- REWA asks for options that a Python module adds to a parser made in another module.
- A class exported under two names in CommonJS, such as `exports.A = exports.B = C`, was compared as a function under one name and as a class under the other.

## 0.3.0-beta.2

[How to upgrade](docs/upgrade.md)

### Added

- **Methods of classes are compared.** For TypeScript, JavaScript and Python originals with a Rust port, REWA makes an object, calls other methods first, and compares the answer and what the object shows. A difference comes with the shortest calls that lead to it.
- Classes without declared types are compared too, also constructor functions with methods on their prototype. REWA learns what makes an object from `.d.ts` and `.pyi` files, from tests, and by calling the original.
- **Methods are called on objects that the tests of the original make.** A constructor that checks its text refuses most made-up values, so REWA starts from the ones in the tests and changes one argument at a time.
- **A function or class is compared although one optional parameter has no form in another language**, such as a callback, a stream or a compiled pattern. No call gives it, and the result names it.
- About 40 small patterns are inputs where a parameter is read as a regular expression, with texts on which engines differ.
- **A Rust port may keep JSON values in `serde_json::Value`, in an `IndexMap` or in a list of pairs.** REWA builds and reads all three.
- **`rewa http check` finds a file server that gives away files outside of its folder.** It asks for whole paths and drive letters, which replace the folder when a program joins paths.
- `rewa http check` tries names that no file can have, streams of a file, a dot at the end of a path, and raw `<` and `"` in a query.
- **A request can be its exact bytes**, such as `"raw": "GET /a.txt HTTP/1.0\r\n\r\n"`. For these requests, REWA also compares whether the server closes the connection. A header can be a list of values.
- **`rewa rewrite note --known` keeps a difference that you accept.** The final check counts it in its headline and lists it with your reason. It changes no result.
- The final check of a rewrite says for each program and server how many extra cases it made, and what it saw and did not compare.
- `rewa rewrite start` on an open rewrite adds functions that a newer version of REWA finds. What is written, checked and noted stays.
- **`rewa app record` keeps earlier answers.** A new case no longer makes REWA record all others again. `--fresh` records everything.
- `env` in `rewa.app.json` sets variables for both programs, and inside `source` or `candidate` for one.
- **`rewa app replay` makes up to 300 more cases from the recorded ones** and runs both programs on them. It tries an empty value, an option twice, input without a last line end, a missing file and 18 more kinds. The final check of a rewrite, `rewa measure` and the MCP server use them too.
- `rewa app replay --case <name>` repeats one case and prints both answers. `--extra <n>` sets the number of extra cases, and `ignore.extra` in `rewa.app.json` leaves out kinds.
- **A port that hangs on long input fails.** When everything else matches, REWA tries texts and lists of up to 100,000 characters or items. A port that crashes there or gives another answer fails too. Speed itself is not compared.
- **`rewa http check` finds a port that stops to serve.** It asks the port again after the last request and repeats errors 40 times. The result names the request that took the last thread or left a lock closed.
- **`rewa http check` sends 40 requests at once.** It finds a port that mixes up answers, and one that lets requests wait for each other where the original does not.
- **`rewa http check` sends raw requests that no HTTP client makes.** A port fails when it answers a request that hides in the body of another one.
- `rewa http check` tries data that breaks programs: a number beyond the range of a double, half of an emoji, 200 nested lists, and fields named `length`, `constructor`, `__proto__` and `toString`.
- `rewa http check` adds 80 items with values of several types to a list and then repeats the requests that read and sort it.
- `rewa http check` tries headers outside ASCII, a header that comes twice, a broken content type, and edge values of `Range`, `Accept-Encoding`, `If-None-Match` and `If-Modified-Since`.
- **`rewa http check` shows differences that it saw and does not count**, such as another ETag or another error page of the framework, with both values. Before, it listed them as values that the original changes.
- `rewa rewrite note --skip "<function>"` takes out a function that the new program does not need. `--skip "the library"` does the same for a library that nobody calls any more.
- A case of `rewa app` can give bytes that are no text on standard input, with `stdinBase64`.
- **A benchmark of realistic mistakes that anybody can run**: 72 ports of 12 functions, 54 of them wrong, with `npm run benchmark:mistakes`.
- **A JavaScript or Python function without types is called with the values of its tests**: from calls, tables, loops, `test.each`, `parametrize`, variables and files beside the test. For semver REWA finds the types of 41 functions instead of 18.
- Declared types beside the original are used: a `.d.ts` file, the `types` file of `package.json`, or a `.pyi` file. The original stays as it is.
- **`rewa rewrite` names what nobody recorded.** The final check reads the routes, commands and options of the original. It is incomplete until each one is recorded or taken out with a reason: `rewa rewrite note --skip "POST /orders" --why "<reason>"`.
- **Large projects folder by folder.** `rewa rewrite start --only <folder>` on an open rewrite adds the folder and keeps what is written and checked. A system of several services gets one program for each service, so one can take the place of the old one while the others stay.
- **`rewa rewrite map` shows how the parts of a system work together.** It finds requests to routes, started programs, shared files, C functions, database tables and services of a Compose file. Each brief names the links of its files.
- **`rewa http shadow` compares both versions on live requests.** The original answers your users, and the port gets a copy afterwards. The report holds no data of your users.
- **`rewa http` compares what a server asks of other services.** Name them under `outgoing` in `rewa.http.json`. After the first recording, both versions get the stored answers.
- `headers` in `rewa.http.json` goes with every request, for example the key of an API.
- **One `rewa.http.json` starts a server in several ways.** Name each way under `variants` with its arguments or variables. REWA records and checks all of them.
- `rewa http check` makes more unusual requests: a nested key and a pattern in the query, a broken percent sign, special letters in a path, a doubled slash, a parent folder, and a reference that is null.
- When a few cases differ, `rewa measure` measures the others and says how many it left out.
- A port that prints stack frames of the original's runtime gets a warning.
- The final check of a rewrite names functions that match the original while nothing in the port uses them.
- `rewa rewrite start` names libraries that the original only tries to load as optional.
- A second `rewa rewrite check --all` takes over the results of packages that have not changed. `--fresh` compares everything again.
- `rewa rewrite note --for <package> "<sentence>"` tells the writers of the packages that use this one what its declarations do not show.
- When several packages have the same mistake, `rewa rewrite next` proposes one rule for all writers.
- The brief for a Rust port names the settings and habits that keep it exact and fast. For 146 libraries of npm and PyPI it names a crate that does the same, and where the two differ.
- An input that a port failed once is tried again in every later check of that function.
- More inputs: days that date code gets wrong, words outside ASCII with a width that fits them exactly, and a number next to its own text.

### Fixed

- **On Linux and macOS, the virtual environment of a Python program was not used** by `rewa app`, `rewa http` and `rewa measure`. The program now finds its packages.
- **The final check ended with an internal error as soon as one exported JavaScript function called another one**, or read a property of a JSON file.
- **A page with a broken script could pass.** Inside of `<script>` and `<style>`, REWA now compares the exact text and no longer reads HTML escapes as signs.
- **A Rust port is checked with the versions in its own `Cargo.lock`.** Before, REWA took the newest version of each crate, which may not build.
- **A right Rust port was refused when an enum of values had its list before its map.** `{}` is an object and `[]` a list, in whatever order the variants stand.
- A right port was refused when a type contains itself, because deeper numbers counted as `bigint`.
- Both sides get the properties of an object in the same order, also when names such as `10` come first in JavaScript.
- A public field of a Rust struct counts like a method with `&self`. A type that REWA cannot read hides only itself, and not the whole class.
- `rewa app record` no longer copies an unchanged `fresh` folder for every run. 183 cases with 156 files took 206 seconds, and take about 26 now.
- Warnings that Python, Node.js or a Python library write about themselves are left out of the comparison, like stack traces.
- `rewa http record` dropped every answer when one could not be read. It now keeps the others, names the request with the reason, and ends incomplete.
- A random token in a page was taken for a difference when two of them shared a letter by chance.
- A package of a rewrite was built with an older version of a package it uses, when only the visibility of a module had changed.
- Every build of a rewrite uses an installed Rust toolchain that links. When there is none, the check says so instead of blaming the port.
- `rewa rewrite` and `rewa gate` name a decorator factory or a middleware as not compared, and no longer ask the port for it.
- `rewa gate` says in words why it can call no public function, instead of printing JSON.
- **A library passed although none of its functions was compared**, when the program around it matched. The final check is now incomplete until a function was compared or the library is taken out with a reason.
- **`rewa rewrite` could plan to call a function that starts a program** through a terminal library such as `node-pty`. REWA calls no such function.
- **`rewa rewrite check` did not name functions that it left out** when another function of the package differed.
- Functions in the `__init__.py` of a Python package were left out without a word.
- A request to a route with a computed or generic address, such as `/:resource/:id`, counts for that route.
- A package with a `[[bin]]` or `default-run` for a file that is not written yet did not build in the check.
- A function that takes long in the original too, such as one that counts up to its argument, no longer holds up the check.
- For Ruby and C++ originals, REWA no longer makes calls that leave out one parameter and give a later one.
- `rewa plan` prints a `Result` for a function that only throws inside a constructor it calls.
- A function with several forms in a `.d.ts` file was refused. REWA now uses the form that fits the tests, else the last one.
- Properties of an error, hints of Node.js and chained errors of Python are left out like the rest of a stack trace.
- A function with a type of its own that REWA cannot fill from outside is named with the reason, instead of failing the port.
- **A wrong port could pass because REWA never left out an argument.** Now it calls each function of a Python, PHP, Ruby, C# or Kotlin original with and without its default values. `rewa plan` prints them as optional parameters.
- **A port that ignores its input could pass** when the original gave the same answer to every input. Such a function is now named as not checked.
- **A wrong port of a Rust original could pass** when only one variant of an enum was wrong and that variant has named fields.
- **Four wrong ports in our comparison with other tools passed**: three with a mistake in dates, one that counts bytes instead of characters. All four are stopped now.
- **`rewa http check` said `PASSED` when every request ended with an error.** It is now incomplete and says what to change.
- **`rewa rewrite check --all` said that nothing is left to repair** for a library whose functions REWA cannot call. It now says that nothing was compared, and how to compare it with a small program.
- **A port could pass although a type was only a guess.** When every call gives null or an error, or no value changes the answer, the function is now named as not checked.
- **`rewa rewrite check --all` said that nothing differs after a package was blocked.** It now compares a blocked package that compiles, and repeats what its last check found.
- **`rewa measure` counted the build folder of the port as part of the original.** It now counts what npm packs or pip installs, with the packages that are needed to run.
- **`rewa measure` called a port faster when the original only waits**, for example for a timer. Such numbers now say "mostly waiting".
- **A right port of a Python or Ruby function was refused** because whole numbers there have no limit. A port that stops with an error at 64 bits is right.
- **`rewa app` and `rewa http` refused right ports because of stack traces.** They leave the traces of eight languages out on both sides and say so.
- `rewa http check` finds a port that ends with an error up to half a second after its last answer.
- A check of one package hid the real compiler error when it was in an extra file that the package uses.
- `rewa rewrite start --only <folder>` lost the commands that begin in the folder.
- The command of a package gets the main file of the new project, and a script beside it gets a file and a name of its own.
- A plan that is made again no longer takes launchers, cases and run records of REWA for a part of the project.
- `rewa rewrite brief <package> --again` begins the count of failed checks again for whoever takes the package over.
- `rewa plan` ended with an internal error when a `.d.ts` file stood beside a JavaScript file that an `index.js` loads.
- A property that only a test passes, and that the function never reads, was a required field of the port.
- Functions of an exported object are compared: `export default { ... }`, an object that gets its functions later, and UMD wrappers.
- `rewa app record` names all wrong cases at once, and its example fits the language of the project.
- On Linux and macOS, a second Ctrl+C in `rewa http shadow` or `rewa http capture` could leave the started servers running.
- Right Go ports of Python functions were refused for the form of an error. A returned or thrown `ErrValue`, a type `ValueError` and a plain error with the same text all pass.
- A right Rust port was refused when an `Option` field was `None` and the original had no such property.
- A whole float reached an enum with `Int` and `Number` as `Int`. Now `2.0` is a `Number`.
- A Go type with its own `UnmarshalJSON` gets its value as JSON. A pointer to a pointer tells null from a missing field.
- When no input of one form could be used, such as one kind of object, the result names that form and is incomplete instead of passed.
- `rewa http check` could refuse a right port by chance when the original sends two items in an open order, or when the port pauses once for some seconds.
- `rewa rewrite` planned a project twice when a `lib` folder held the compiled form of `src`. It now leaves out compiled files and files that Git ignores.
- Functions of a Go module, a crate or a Dart package in a subfolder were never compared.
- A Rust port that uses crates was not built with Cargo when its first crate stood directly under `[dependencies]`. The same holds for values that a crate takes from its workspace.
- A Rust port that embeds a file with `include_str!` did not build in the check.
- On Windows, REWA uses an installed Rust toolchain that links when the default one does not.
- Calls in the tests of a Python, PHP, Ruby, C# or Kotlin original that name arguments or leave them out are used as inputs.
- A JavaScript option without a default, such as `b` in `function f({ a = 1, b } = {})`, was never given and not named.
- Functions that read `this` are named as not checked.
- Methods of a Rust type that REWA cannot create are named as not checked.
- A port of a Python original in TypeScript or Go can use the usual error names of its language for ten more kinds of errors.
- When both sides show the same text for an error, the result says under which name the port gives it.

## 0.3.0-beta.1

[How to upgrade from 0.2.0-beta.2](docs/upgrade.md)

### Added

- **`rewa rewrite` rewrites a whole project.** It reads the project, orders its packages so that every package comes after what it uses, and creates the empty project of the new language. Each package gets a brief for one writer and a check of its own. `rewa rewrite check --all` compares the finished program and writes a report.
- **One agent for each part.** The new skill `rewa-rewrite` leads the work. Three sub-agents help: `rewa-scout` records the original, `rewa-porter` writes one package, and `rewa-reviewer` checks the result with inputs that no writer has seen. In Claude Code the workflow `/rewa:rewrite` runs them side by side.
- **`rewa http` compares web servers.** It sends the same requests to the original and to the port, and compares status, headers, cookies, redirects, bodies and files. It makes more requests from yours, such as a missing field or an unknown id. `rewa http capture` and `rewa http import` write the requests for you.
- **`rewa measure` compares speed, memory and size.** It measures only a port that passes its check, and names a difference only when the two sides do not overlap.
- Hooks for Claude Code and Codex. A new session shows how far an open rewrite is. A writer goes on until its package passes or is blocked.
- `rewa setup` adds the skills to 24 coding agents and the sub-agents to six of them: Claude Code, Codex, Cursor, Gemini CLI, OpenCode and Grok Build.
- Seven new languages: Java, Kotlin, C#, PHP, Ruby, C++ and Dart work as originals and as ports. Go and Rust now also work as originals. Rust and Python now work as ports of every original.
- `rewa gate` checks a whole package in one command and prints a short summary. The full list of differing calls is in `.rewa/last/report.md` and `.rewa/last/report.json`.
- `rewa plan` prints the declaration of each function in the port, the conventions and the calls in the source that behave differently in the target language.
- `rewa web` records what a web application does in a browser and repeats it against the rewrite.
- `rewa doctor` lists the compilers of every language and how to install the missing ones.
- `rewa` alone in a terminal opens a home screen: type `/` for a command, or write what you want in plain words. It asks for missing values and offers what your folder has. In a pipe and in CI `rewa` prints a short start text.
- A running `rewa gate` shows one line per step with a bar, counts and time. On a terminal the result is a card, with the answer of the original and of the port under each other. Pipes, CI and `--json` print plain text.
- More inputs: values next to the numbers in the source, equal values, swapped parts of known texts, special values inside lists, regular-expression edge texts, and a text with every ASCII sign tried with each option. A second random seed comes from the port.
- The check of a TypeScript package in Go tries values of the declared types: unions, tuples, records, nested objects and options. Before, it mostly repeated the calls of the tests.
- `rewa plan` and `rewa gate` name what no call gives, such as a callback, and the enums that are only compared through other functions.
- Notes on what behaves differently in C++ and Dart, for 26 and 27 topics.
- Java, C# and Ruby originals are also called with null when their code answers it.
- Named types of Python originals: `NamedTuple`, `TypedDict`, `dataclass`, `Enum`, `Literal` and type aliases.
- Public functions that another call makes, such as `export const upper = alias(pascal)`, are checked too.
- An app whose `package.json` names no entry is checked function by function.
- A program that keeps something between calls is also compared call by call in one process.
- Benchmarks: a [language matrix](bench/language-matrix/README.md), [Rust mutants](bench/rust-mutants/README.md) and a comparison of an [agent alone and an agent with REWA](bench/agent-ab/README.md).

### Changed

- **Exit codes.** 0 passed, 1 the port differs or does not build, 2 wrong command line, 3 incomplete, 4 invalid receipt. Before, 2 meant several things.
- **MCP tools.** The server offers five tools: `rewrite`, `plan`, `gate`, `compare` and `doctor`. `rewrite` leads the rewrite of a project. `compare` checks a program, a web server or a web application. `--tools all` adds the older ones. `plan` and `gate` do their work in one call and send progress. The list of tools costs an agent about 1,300 tokens. It was about 4,535.
- **Skills.** There are three skills: `rewa-rewrite` leads the rewrite of a project, `rewa-port` writes one function or library, and `rewa-gate` checks a port with contracts and receipts. There is one reference file per target language. `rewa-review`, `rewa-go` and the other old skills are gone, and `rewa setup` replaces them.
- **Help.** `rewa --help` lists the commands by task and in plain words.
- `rewa app` and `rewa web` use `rewa.app.json` and `rewa.web.json` of the current folder when `--config` is left out.
- `rewa app` keeps one record for each configuration of a folder. When only the cases change, it asks the original again by itself.
- **Error texts.** REWA compares the text of an error that the original wrote itself. It does not compare a text that comes from the runtime, such as "Cannot read properties of undefined".
- **Errors in a Go port.** A `panic` with an error or a text counts as a throw, as a returned `error` does. A crash, such as an index out of range, still fails.
- **Literal types.** A parameter of type `"asc" | "desc"` or `4 | 8` only gets those values.
- **Huge answers.** A generated call whose answer is larger than 512 KB is left out and counted, so the other calls are still compared.
- **Classes that cannot be called.** REWA names public classes that no call can reach, so the result is incomplete instead of passed.
- **Speed.** The gate of five Rust functions takes 6.4 s. It took 195 s in 0.2.0-beta.2.
- **Time limits.** The check of a TypeScript package in Go waits up to 5 minutes for a build and 15 seconds for a command. It was 90 and 3 seconds.
- The MCP server writes its logs to `~/.rewa/runs`, not to the folder of the project.
- The repository moved to `https://github.com/ducvuathuduc/twinport`.

### Security

- `rewa plan` no longer runs code of C#, PHP and Ruby originals without `--approve`.

### Fixed

- `rewa ... | head` no longer ends with a stack trace.
- A right port was reported as different when an optional argument was left out, because `undefined` was compared with null.
- A right port was reported as different when a list held NaN.
- A right port was reported as different when a parameter was a list of `bigint`.
- A right port was reported as changing an argument that it never touched, because the runner wrote the argument back in the shape of the port.
- A right Rust or C++ port with a plain field was refused when the original left the property out.
- A right Rust port with `T: Into<Input>` was reported as not building.
- A right port was reported as different when a parameter took one of a few texts or numbers, because REWA passed other values.
- A right Go port was reported as different when a test of the original cast its argument to a type that the port does not have.
- A right Go port did not build in the check when the package exported an enum.
- A wrong port that joined a list option with a comma instead of nothing could pass.
- A wrong Go port of a package could pass when only two equal parts of an object or a tuple show the mistake.
- `rewa plan` printed declarations that do not compile: destructured parameters, reserved words and named types. All eleven target languages are fixed.
- `rewa app` and `rewa web` stopped with an error when a command named a folder.
- On Windows, a program that still held its folder open could cost the answer of a finished check.
- On Windows, `rewa app` did not start a program that was built without `.exe`, and it gave a Go or Rust port another time zone than the original.

## 0.2.0-beta.3 (unreleased)

Built from tracked source. 0.2.0-beta.2 on npm was packed from a working tree that was never committed, so its package planner existed only in the tarball (bug 8 below).

### Fixed: false PASS and wrong-scope bugs found in 0.2.0-beta.2

| Bug | What was wrong | Commits |
| --- | --- | --- |
| 1 | `rewa repo` treated 9007199254740992 and 9007199254740993 as equal, so a port with wrong large integers passed. Package observations now compare exact JSON numbers, and a source value JavaScript cannot hold exactly is refused (incomplete). | `0c1b1e2` fix: compare package observations with exact JSON numbers and refuse unrepresentable source values (bug 1) |
| 2 | A Repair Guard repair could fix two cases, break a third and still be kept. The Guard now keeps every previously passing case by default, and its rejections stay within fixed size bounds. | `606cb0a` fix: Repair Guard keeps every previously passing case by default (bug 2); `cc53b6c` fix: keep Repair Guard rejections within fixed size bounds (bug 2, review F1) |
| 3 | Sparse array holes and `undefined` compared equal. They are now distinct, and a trace that lost them is refused. | `5a61ffe` fix: keep sparse array holes distinct from undefined and refuse traces that lost them (bug 3); `ee3a541` test: pin the package-oracle refusal of sparse array results (bug 3, review F2) |
| 4 | The package planner planned `src/index.ts` instead of the entries declared in `package.json` `exports`. | `f87d5a2` fix: plan the declared package entry and skip declare statements (bugs 4, 5) |
| 5 | `declare` statements were listed as runtime exports, so a file with 5 runtime exports listed more names. | `f87d5a2` (same commit) |
| 6 | Aliased and default exports could not be recorded. | `a98aa48` fix: record aliased exports and fail candidates that drop the public export (bugs 6, 7) |
| 7 | A candidate that stopped exporting the checked function could pass. | `a98aa48` (same commit) |
| 8 | npm beta.2 and the GitHub source differed. Packing is now reproducible from a clean checkout, and the release check compares two fresh clones and every packed `dist` file with tracked source. | `39940cd` build: reproducible, checkout-independent packing and a release provenance check (bug 8); `1a3b7af` fix: create the pack destination in the release check |
| 9 | Non-Go package scope was accepted, and a rustc that cannot link counted as present. Both are now refused or reported as a missing toolchain. | `bd7839e` fix: refuse non-Go package scope and treat an unlinkable rustc as a missing toolchain (bug 9) |
| 10 | The TypeScript to Go package workflow ignored file effects, so a port that copies where the original moves a file passed. | `4351984` fix: compare file effects in the TypeScript->Go package workflow (bug 10) |
| 11 | `rewa project` started running code before it knew that an oracle, a case or an entry was missing. `--preflight` now lists every blocker without running code. | `5ecec6e` feat: project preflight blocks missing oracles, cases and entries before any code runs (bug 11) |
| 12 | The docs claimed more than beta.3 checks. | `a97673d` docs: describe what beta.3 actually checks (bug 12) |

Also: `3f3566d` fix: load the TypeScript compiler lazily in the package planner; `94a197a` fix: finish the imported package workflow (worker spawn, evidence location, HTTP test); `6c64c7c` test: run Rust and Cargo build tests only where rustc can link.

### Engine

- Float payloads that are not a binary64 value (`1.0000000000000001`, `1e-400`, `1e400`) are a protocol error, so the case is incomplete instead of rounded. `537a159` fix(engine): refuse float wire text that is not a binary64 value
- Retagging an int as a float keeps an int that a float cannot hold exactly, so 2^53+1 no longer passes against 2^53. `2232b19` fix(adapters): keep an int that a float cannot hold exactly when retagging
- Audit chains are verified against the exact bytes of each line. `111a773` fix(audit): verify the audit chain against the exact bytes of each line
- A Repair Guard store lock left by an exited process is taken over. `9a7cd42` fix(guard): take over a Repair Guard store lock left by an exited process
- UTF-16 contract, manifest and reviewer input files get exit 2 with a hint to save them as UTF-8. `4ab1005` fix(rewa): name UTF-16 contract, manifest and reviewer input files
- `parseExact` refuses JSON nested deeper than 1000 levels. `1c51530` fix(rewa): refuse JSON nested deeper than 1000 levels in parseExact
- Go review returns incomplete (`uncovered-code`) instead of passed when a candidate statement never ran in any scheduled call. It builds the runner with `go build -cover` and names the blocks. A fault that fires only on call 5000 or only on an input no case contains no longer passes. `a36b55b` fix(review): return incomplete, not passed, when a Go candidate statement never ran
- `rewa check --repo .` works from inside the source checkout. `c8ee980` fix(check): accept --repo . from inside the source checkout

### MCP server

- 19 tools, each with a title, annotations and an output schema, and server instructions with the gate loop. `aa7e106` feat(mcp): tool titles, annotations, output schema and gate-loop instructions
- `check`, `verify` and `evidence_show` on the CLI code. `83c1f31` feat(mcp): check, verify and evidence_show tools on the CLI code
- `doctor`, `selftest` and `app_replay`. `77a23bb` feat(mcp): add doctor, selftest and app_replay tools
- Results capped at 24 KiB with `truncated` and `next`. `0b0a760` feat(mcp): cap every tool result at 24 KiB
- Code-running tools run in a child process per call (`--max-parallel`), with cancellation and progress. `3e27cc0` feat(mcp): run code-running tools in a child process per call
- `server/discover` answers with the SDK's protocol revisions. `3109765` feat(mcp): answer server/discover with the SDK's protocol revisions

### New commands and outputs

- `rewa app record | replay | verify`: whole-program checks of exit code, stdout, stderr and file effects. `fb66250` feat: rewa app record/replay/verify with exit code, output and file effects
- `rewa selftest`. `61a81c4` feat: rewa selftest plants wrong and correct candidates and reports which were caught
- `--junit` and `--sarif` on check, project, review and app replay, and a composite `action.yml`. `54948b5` feat: --junit and --sarif on check, project, review and app replay, plus a composite action.yml
- `rewa coverage`. `e3fe1c0` feat: rewa coverage lists comparison constants without a recorded case at c-1, c or c+1
- `check --known-failures` with an owner-pinned SHA-256; the status stays failed. `2277be5` feat: check --known-failures with an owner-pinned SHA-256 lists known failing cases and keeps the Status failed
- `rewa doctor --task <task>` and `--json` (exit 5 when a toolchain is missing). `0e35d8a` feat(doctor): add --task and --json and export doctorReport
- `rewa mutate`: plants small changes in a copy of a passing candidate and lists the ones the gate still passes. `bb32225` feat: rewa mutate plants small changes in a copy of a passing candidate and lists the survivors (W20)
- `rewa app drift`: lists the recorded cases whose answers changed in the source or the candidate; `app verify` and `verify` name a receipt whose source changed as stale (decision still invalid). `ddedc64` feat: rewa app drift lists recorded cases whose answers changed in the source or the candidate (W27); `3edc166` feat(verify): name a receipt whose source changed since the check as stale (W27)
- `rewa drift`: records the source again on a trace's inputs and lists the changed answers, with a candidate verdict. `src/rewa/drift.ts`, `src/toolkit-cli/commands/drift.ts` (W27)
- Experimental Rattle target, not verified on a real Rattle toolchain. `b882925` feat: add experimental rattle target (unverified on a real Rattle toolchain)

### Agents, plugins and hooks

- Plugins renamed to `rewa`; every plugin starts the server with `npx -y rewa-agents@<version> mcp` and no API key. `a6875aa` feat(plugins): rename the plugin surface to rewa and launch MCP with npx
- Four gate Skills replace the per-pair Skills. `793d53c` feat(skills): replace the pair x task skills with four gate skills; `431fbe3` docs(agents): describe the check/verify gate loop in the subagent templates
- Hooks: no Stop-hook loops, no temp-folder leaks, no absolute paths, and setup merges into existing hook lists. `9300baa` fix(hooks): stop Stop-hook loops, temp-dir leaks and absolute paths; merge into existing hooks
- Go and Cargo are found in the usual install folders on every OS. `ff16ae2` feat(setup): resolve Go and Cargo from the usual install directories on every OS
- MCP Registry `server.json`, `gemini-extension.json` and `mcpName`. `573fa5c` feat(dist): add MCP Registry server.json, gemini-extension.json and mcpName
- `5506acf` test(setup): dry-run every tier-1 agent and require the rewa server key

### Release, CI and benchmark

- `hygiene-check`; tracked root working notes removed. `47b9967` chore: add hygiene-check and drop tracked root working notes
- CI runs the repo checks; a tag-driven npm release workflow with provenance is added but has not run. `f1c55b5` ci: run repo checks in CI and add the tag-driven npm release workflow
- typescript and zod pinned exactly. `6f530c7` build: pin typescript 5.9.3 and zod 3.25.76 exactly; test tarball budget and local paths
- The release check installs under a path with a space and non-ASCII characters. `114083e` chore: release-check installs under a path with a space and non-ASCII, runs the bin shim and a size budget
- CI tests fail instead of skipping when Go or Python is missing. `7ee6553` chore: require toolchains in CI tests and list the final MCP tools in the skills
- Offline gate-accuracy benchmark (`npm run benchmark:gate`) with committed results and a CI regression gate. On 67 labeled items at a36b55b: 59 expected decisions, 0 of 42 wrong candidates passed, 0 of 22 correct candidates failed, 2 Go items incomplete because a faulty statement never ran, 6 Rust items incomplete without a linker. At fc377b2, before the coverage check, 2 of 42 wrong candidates passed. `5737f6f` feat(bench): add the offline gate-accuracy benchmark (npm run benchmark:gate); `7f9a2c3` chore(bench): commit the measured gate-accuracy results and gate CI on them

### Open decisions

These stay as implemented and are open for the maintainer:

1. **Package planner.** The tracked planner `src/port-project/analyze.ts` replaces the inline planner that existed only in the npm beta.2 tarball. It is a later revision, not the exact beta.2 source. For the same packages it plans the declared `exports` entries and skips `declare` statements (`tests/release/beta2-planner-delta.test.ts`).
2. **Repair Guard retention.** Per-case retention is the default. `--retention count` (MCP `retention: "count"`) compares failure counts only, as before. The mode is part of the store policy, so switching needs a new store.

### Not in this release

- The model arm of the benchmark (an agent with and without REWA, same model and budget, hidden holdout) was not run. See `docs/benchmark-plan.md`.
- The release workflow, the plugin installs through the Claude Code marketplace, Codex, Cursor, `npx skills add` and Gemini CLI, and the plugin hooks inside those clients were not run end to end.
