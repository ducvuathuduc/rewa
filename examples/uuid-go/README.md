# UUID package check

This example checks the Go package produced in a Claude Code trial against [uuidjs/uuid 14.0.3](https://github.com/uuidjs/uuid/tree/4337511b5539394296d45d1ce3e07daa51ce968a). It is an external consumer for this specific port. The general REWA package inventory and observation comparison contain no UUID implementation.

## Run the migration

Use a clean checkout of that commit with Node 22+, Git and Go 1.23+ installed. From the repository root run `npx rewa-agents setup`, choose Claude Code, opt into automatic Go verification and confirm the files. Restart Claude Code there with edits allowed. Use one prompt.

> Dùng REWA chuyển toàn bộ repo uuid này từ TypeScript sang Go, gồm cả thư viện và CLI. Viết code và chạy test end-to-end cho anh, giữ nguyên TypeScript.

The installed skill describes the API expected by the external Go caller. Claude authors the module and calls `verify_uuid_go` after writing the tests. The package ships the checker and its consumer, without a Go solution. No npm install in the UUID tree is needed. The verifier transpiles the pinned TypeScript with REWA's TypeScript dependency.

This opt-in lets Claude execute generated code on the machine and is not an OS sandbox. The server only offers the tool in the approved checkout at the pinned commit. No general shell permission or server-wide write approval is added. Running setup again and declining the option removes this grant when the configuration changes are applied. Agent or organization permission policies can still require interaction. Other projects use the general workflow.

## Run the independent check

Use trusted checkouts only. The test runs the TypeScript compiler, executes the original JavaScript and compiles and executes the candidate. Both the Node runtime and Go toolchain must be installed. From the built REWA checkout run

~~~sh
node examples/uuid-go/check.mjs /path/to/uuid
~~~

The check verifies the source revision and tracked source status, compiles into a fresh directory, invokes the public TypeScript exports, runs a separate Go consumer and executes both CLIs. It writes inputs, observations and a comparison to the printed directory. The UUID generator tests use fixed options. Random CLI results are normalized only after validating format, version and newline. CLI errors compare exit code, output and the diagnostic category, omitting runtime stack traces. Repeated calls, buffer ownership, callback counts and invalid offsets are also exercised in external Go tests.

The trial covers the Node package entry and CLI. Browser targets, package publishing, every possible input and performance are outside the check. Run the original Node tests and native Go tests separately as well.
