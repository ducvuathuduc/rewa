# Real projects, rewritten in Rust

Ten open-source programs in JavaScript and Python, and the desktop part of one app in TypeScript. A coding agent rewrote each one in Rust with REWA in December 2026. The whole checks below ran again on 31 December 2026 with REWA 0.3.0-beta.3.

## What matches

| Project | What it is | Lines | Lines in Rust | Command lines compared | Requests compared | Set-ups that match | Whole check |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| [json-server](https://github.com/typicode/json-server) 0.17.4, JavaScript | REST server with a command line | 1,216 | 6,562 | 101 | 336 | 4 of 4 | passed, 4 known |
| [http-server](https://github.com/http-party/http-server) 14.1.1, JavaScript | static file server | 1,344 | 4,082 | 231 | 7,129 | 20 of 20 | failed |
| [semver](https://github.com/npm/node-semver) 7.7.3, JavaScript | version numbers of npm | 2,560 | 3,989 | 296 | – | 1 of 1 | passed, 2 known |
| [mustache.js](https://github.com/janl/mustache.js) 4.2.0, JavaScript | templates | 764 | 2,851 | 252 | – | 1 of 1 | passed, 11 known |
| [js-yaml](https://github.com/nodeca/js-yaml) 4.1.1, JavaScript | YAML reader and writer | 4,312 | 4,488 | 1,042 | – | 3 of 3 | incomplete |
| [tabulate](https://github.com/astanin/python-tabulate) 0.9.0, Python | tables as text | 2,836 | 5,626 | 1,018 | – | 2 of 2 | incomplete, 3 known |
| [markdown2](https://github.com/trentm/python-markdown2) 2.5.4, Python | Markdown to HTML | 4,259 | 6,513 | 677 | – | 3 of 3 | failed, 5 known |
| [pyfiglet](https://github.com/pwaller/pyfiglet) 1.0.4, Python | text drawn with FIGlet fonts | 1,175 | 3,047 | 1,790 | – | 7 of 7 | passed |
| [httpbin](https://github.com/postmanlabs/httpbin) 0.9.2, Python | server for testing HTTP clients | 3,524 | 5,932 | 75 | 1,612 | 2 of 2 | passed |
| [sqlparse](https://github.com/andialbrecht/sqlparse) 0.5.4, Python | SQL formatter and parser | 4,126 | 11,136 | 1,270 | – | 2 of 2 | failed |

- A set-up is one way to call or start the program, with cases of its own.
- Command lines and requests are the recorded ones and those that REWA made from them.
- "Known" differences are kept on purpose. The report of each project lists them with the reason.
- "Incomplete" means that nothing differed, but REWA could not compare everything: the part it could not compare is not in the published package, or needs a library that is not installed.

All 45 set-ups match in every compared case. Five whole checks pass, two are incomplete and three fail:

- **js-yaml** and **tabulate**: nothing differs. The only parts that REWA could not compare are two demo packages that the published package leaves out, a helper whose Rust types differ, and a benchmark that needs three Python libraries that are not installed.
- **http-server**: the calls that compare the functions of its library do not build. The port has no public function for `opts` (the options of `lib/core/opts.js` are a struct), and the calls of `show-dir` do not compile. Its 20 set-ups all match.
- **markdown2**: `Markdown.convert` gives back the text in the original and a struct with the text and more in the port, and the `Markdown` object shows none of the public attributes of the original.
- **sqlparse**: the port keeps a parsed statement as a view, so the class `Identifier` has no counterpart in Rust. The package `sql` is blocked and 4 of its functions differ. Both commands pass.

## What still differs

| Project | State | What REWA still finds |
| --- | --- | --- |
| json-server | passed, 4 known | A JSON body with thousands of nested lists (the stack of V8); middleware that replaces `res.send` or `res.jsonp`; `localeCompare`, `Buffer` and `URL` in scripts that run in Boa; `?hasOwnProperty_ne=1` and `If-Unmodified-Since: 0`. |
| http-server | failed | All 20 set-ups match. The calls that compare its functions do not build: the port has no public function for `opts`, and the calls of `show-dir` do not compile. |
| semver | passed, 2 known | `NODE_DEBUG=semver` trace lines are shorter; the words of a `TypeError` in `Range.test` and `satisfies` for odd inputs. |
| mustache.js | passed, 11 known | View scripts run in another JavaScript engine (Boa): the API of Node.js, dates and the names of time zones, `Intl` and locales, the last digits of `Math`, the words of errors, thrown objects, unhandled promises, `Proxy` arrays, iterator helpers, and half characters. `Mustache.tags` and `Mustache.escape` cannot be changed for all calls. |
| js-yaml | incomplete | Nothing differs. The packages `build-demo` (a rollup bundle for the browser) and `demo-template` (scripts that need `window`, `document` and CodeMirror) are not in the published package. `makeSnippet` takes other types in the port. |
| tabulate | incomplete | Nothing differs. `benchmark` needs the Python libraries asciitable, prettytable and texttable, which are not installed. 3 known differences: `\N{NAME}` in `--sep`, whole numbers beyond 128 bits, and Python's `FutureWarning` lines. |
| markdown2 | failed | `Markdown.convert` returns a struct in the port where the original returns the text, and the `Markdown` object shows no public attributes. 5 known differences: 200 nested quotes, surrogates, `demote-headers` beyond 64 bits, `--self-test`, and `--encoding utf-7`. |
| pyfiglet | passed | Nothing differs in all 7 set-ups. Its functions are compared as part of the finished program, not function by function. |
| httpbin | passed | Nothing differs: 34 functions in 23,523 calls, and both set-ups. |
| sqlparse | failed | The class `Identifier` has no counterpart in the port, so the package `sql` is blocked and 4 of its functions differ. Both commands pass. |

## Time, memory and size

| Project | Measured | Time | Start | Peak memory | Size to ship | Requests per second | Other programs used |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| json-server | command | 11x faster | 11x faster | no clear difference | 4.0x smaller |  | 5 % |
| json-server | server | mostly waiting | 9.9x faster | 4.1x less | 4.0x smaller | 3.4x more | 3 % |
| http-server | command | 6.2x faster | 6.0x faster | 13x less | 14x smaller |  | 3 % |
| http-server | server | 2.1x faster | 5.0x faster | 6.3x less | 14x smaller | 2.2x more | 2 % |
| semver | command | 4.3x faster | 4.6x faster | 13x less | 55x smaller |  | 9 % |
| mustache.js | command | 3.1x faster | 3.3x faster | 4.3x less | 4.3x smaller |  | 12 % |
| js-yaml | command | 3.2x faster | 4.2x faster | 4.1x less | 40x smaller |  | 3 % |
| tabulate | command | 4.2x faster | 4.3x faster | 4.9x less | 35x smaller |  | 4 % |
| markdown2 | command | 6.0x faster | 6.1x faster | 3.5x less | 15x smaller |  | 6 % |
| pyfiglet | command | 5.9x faster | 5.8x faster | 4.0x less | 5.4x smaller |  | 8 % |
| httpbin | command | 24x faster | 25x faster | 12x less | 5.0x smaller |  | 4 % |
| httpbin | server | 1.2x faster | 18x faster | 8.9x less | 4.9x smaller | at least 3.1x more | 4 % |
| sqlparse | command | 4.0x faster | 3.9x faster | 2.2x less | 14x smaller |  | 5 % |

- These are release builds against the original, 10 runs of each side in turn. A difference is named only when the two spreads do not touch.
- Other programs used 2 to 12 % of the processors during these runs.
- Most of the size of an original is Node.js or Python itself.
- "Mostly waiting" means that the original waits for a timer, so its time says little about its speed.

## What REWA missed at first

After the first agent was done, a second one searched for differences without REWA. It did this for nine of the ten projects, twice for pyfiglet and httpbin. It found 219 kinds of input on which a port differed.

They range from one word in an error to a file server that gave away files outside of its folder. Nearly all needed an input that no case had. Most ports were repaired, and REWA learned to make many of these inputs by itself:

- a value that is empty, very long or given twice, and files without a last line end
- 40 requests at once, broken data, and paths that leave the served folder
- texts of 100,000 characters
- numbers at the edge such as `9007199254740993` and `1e999`, rare letters, and values of environment variables

## The desktop app

The desktop part of [OpenCode](https://github.com/anomalyco/opencode) is an Electron host with 4,256 lines of TypeScript, at commit `9976269`. The new host has 7,479 lines of Rust and uses the WebView2 of Windows. The pages and the server stay as they are.

| Compared | Equal |
| --- | ---: |
| Functions, in 27,691 calls | 40 of 41 |
| Points in both running apps: windows, saved state, page elements, answers to the page | 890 of 930 |

- The packed app is 219 MB instead of 526 MB.
- The host process takes 3 MB of memory instead of about 100 MB. The whole app took about a quarter less, but most of that comes from the server, which ran in another version of Node.js.
- The start is not clearly faster.
- Not compared: native dialogs, notifications, updates, installs of Linux distributions, and systems other than Windows. REWA has no command for desktop windows, so a script of our own did it.

## How it was done

- One agent for each project, with `rewa rewrite`, in 40 to 100 minutes. Then the second agents, then repairs with newer versions of REWA. REWA 0.3.0-beta.3 found more differences in the ports, and the ports were repaired again where the difference was in the port.
- The writers and the searchers were the same kind of agent.
- Everything ran on one Windows 11 laptop with 20 threads and 16 GB of memory.
- The ports are not part of this repository. All numbers are in [2026-12-31.json](results/2026-12-31.json).
