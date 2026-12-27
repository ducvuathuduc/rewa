# Real projects, rewritten in Rust

Ten open-source programs in JavaScript and Python, and the desktop part of one app in TypeScript. A coding agent rewrote each one in Rust with REWA on 27 December 2026. This page shows what matches, what does not, and what REWA missed at first.

## What matches

| Project | What it is | Lines | Lines in Rust | Command lines compared | Requests compared | Set-ups that match | Whole check |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| [json-server](https://github.com/typicode/json-server) 0.17.4, JavaScript | REST server with a command line | 1,216 | 6,516 | 92 | 336 | 4 of 4 | passed, 4 known |
| [http-server](https://github.com/http-party/http-server) 14.1.1, JavaScript | static file server | 1,344 | 3,920 | 232 | 7,128 | 16 of 20 | failed |
| [semver](https://github.com/npm/node-semver) 7.7.3, JavaScript | version numbers of npm | 2,560 | 3,959 | 296 | – | 1 of 1 | failed, 2 known |
| [mustache.js](https://github.com/janl/mustache.js) 4.2.0, JavaScript | templates | 764 | 2,815 | 250 | – | 1 of 1 | failed, 11 known |
| [js-yaml](https://github.com/nodeca/js-yaml) 4.1.1, JavaScript | YAML reader and writer | 4,312 | 4,289 | 978 | – | 2 of 3 | failed, 1 known |
| [tabulate](https://github.com/astanin/python-tabulate) 0.9.0, Python | tables as text | 2,836 | 5,624 | 1,016 | – | 2 of 2 | failed, 3 known |
| [markdown2](https://github.com/trentm/python-markdown2) 2.5.4, Python | Markdown to HTML | 4,259 | 6,513 | 677 | – | 3 of 3 | failed, 5 known |
| [pyfiglet](https://github.com/pwaller/pyfiglet) 1.0.4, Python | text drawn with FIGlet fonts | 1,175 | 3,041 | 1,735 | – | 6 of 7 | failed |
| [httpbin](https://github.com/postmanlabs/httpbin) 0.9.2, Python | server for testing HTTP clients | 3,524 | 5,932 | 76 | 1,612 | 2 of 2 | passed |
| [sqlparse](https://github.com/andialbrecht/sqlparse) 0.5.4, Python | SQL formatter and parser | 4,126 | 11,136 | 1,280 | – | 2 of 2 | failed |

- A set-up is one way to call or start the program, with cases of its own.
- Command lines and requests are the recorded ones and those that REWA made from them.
- "Known" differences are kept on purpose. The report of each project lists them with the reason.
- The port of sqlparse holds long tables for old encodings.

Two whole checks pass. The other eight fail for one of two reasons:

- **Functions with another shape.** Other programs also call these libraries. In Rust, some of their functions take an options struct, an enum or a type of their own. This version of REWA cannot call all of them, and then it reports the function as different.
- **Real differences.** They are listed below.

## What still differs

| Project | Difference |
| --- | --- |
| http-server | A raw `"` or `<` in a query reaches the server behind the proxy with an escape. `-p 1E3` prints another port text. An empty user name gives status 401, where the original ends the connection. |
| semver | The operator of a comparator is an enum in Rust and a text in the original. REWA could not call 23 of the functions. |
| mustache.js | View files are JavaScript and run in another engine. Dates, `Intl`, the API of Node.js and the words of its errors differ. |
| js-yaml | A date as a key lacks the name of the time zone in the language of the computer. The library stops at 100 nested levels unless you raise the limit. |
| tabulate | `showindex=True` and `False` have no form in the library. Whole numbers have 128 bits. |
| markdown2 | 200 nested quotes are converted, where Python runs out of stack. The encoding utf-7 is missing. |
| pyfiglet | Arguments that are no valid Unicode, and the words of some errors for damaged archives. |
| sqlparse | Some rare encodings, such as hz and johab, and letters that only the newest Unicode version has. |
| json-server | Thousands of nested lists are accepted. Scripts run in another engine, without the classes of Node.js. |

## Time, memory and size

| Project | Measured | Time | Start | Peak memory | Size to ship | Requests per second | Other programs used |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| json-server | command | 11x faster | 11x faster | 4.7x less | 4.0x smaller |  | 20 % |
| json-server | server | mostly waiting | 11x faster | 3.8x less | 4.0x smaller | 3.2x more | 25 % |
| http-server | command | 6.5x faster | 6.7x faster | 6.0x less | 14x smaller |  | 16 % |
| http-server | server | 1.9x faster | 5.1x faster | 3.9x less | 14x smaller | 4.2x more | 23 % |
| semver | command | 4.4x faster | 4.2x faster | 12x less | 55x smaller |  | 32 % |
| mustache.js | command | 3.0x faster | 3.3x faster | 4.3x less | 4.3x smaller |  | 32 % |
| js-yaml | command | 3.4x faster | 4.6x faster | no clear difference | 40x smaller |  | 27 % |
| tabulate | command | 4.0x faster | 4.2x faster | 4.9x less | 35x smaller |  | 26 % |
| markdown2 | command | 6.0x faster | 5.5x faster | 5.4x less | 15x smaller |  | 30 % |
| pyfiglet | command | 5.8x faster | 6.0x faster | 4.0x less | 5.4x smaller |  | 28 % |
| httpbin | command | 26x faster | 22x faster | 6.7x less | 5.0x smaller |  | 34 % |
| httpbin | server | 1.3x faster | 18x faster | 8.8x less | 4.9x smaller | at least 3.3x more | 32 % |
| sqlparse | command | 3.8x faster | 5.1x faster | 1.7x less | 14x smaller |  | 35 % |

- These are release builds against the original, 10 runs of each side in turn. A difference is named only when the two spreads do not touch.
- Other programs used 16 to 35 % of the processors during these runs.
- Most of the size of an original is Node.js or Python itself.
- "Mostly waiting" means that the original waits for a timer, so its time says little about its speed.

## What REWA missed at first

After the first agent was done, a second one searched for differences without REWA. It did this for nine of the ten projects, twice for pyfiglet and httpbin. It found 219 kinds of input on which a port differed.

They range from one word in an error to a file server that gave away files outside of its folder. Nearly all needed an input that no case had. Most of these differences were repaired, and REWA learned to make many such inputs by itself:

- a value that is empty, very long or given twice, and files without a last line end
- 40 requests at once, broken data, and paths that leave the served folder
- texts of 100,000 characters

So a pass says that nothing differed in what was tried. It is not a proof.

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

- One agent for each project, with `rewa rewrite`, in 40 to 100 minutes. Then the second agents, then repairs with newer versions of REWA.
- The writers and the searchers were the same kind of agent.
- Everything ran on one Windows 11 laptop with 20 threads and 16 GB of memory.
- The ports are not part of this repository. All numbers are in [2026-12-28.json](results/2026-12-28.json).
