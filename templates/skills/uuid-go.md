## Trusted uuidjs/uuid TypeScript to Go migration

When the user requests this migration in uuid and the REWA tool verify_uuid_go is available, follow only this section. The owner enabled this verifier during setup. The tool takes no arguments. It does not write your port. You must implement the package yourself. Use the editor, Read, Glob and Grep. You do not need shell commands, installs, subagents, external scripts or unit recordings.

1. Call REWA plan with repoRoot ".", pair "typescript->go", scope "package". Check whether go-port/ exists. Preserve existing work. Create go-port/go.mod with module github.com/uuidjs/uuid/go-port and Go 1.23. Start writing files immediately. Read src/index.ts, then read and port one small group at a time. Keep the original checkout intact.
2. Write an importable package uuid using the Go standard library. The independent consumer expects these signatures. Preserve all 14 exports, including MAX and NIL. Export DNS and URL too.

   - Validate(string) bool, Parse(string) ([]byte,error), Version(string) (int,error), Stringify([]byte,int) (string,error).
   - V1, V4, V6 and V7 each take a pointer to the corresponding Version1Options, Version4Options, Version6Options or Version7Options and return (string,error). Use exported fields matching source options. Use Msecs *int64, Nsecs *int64, Seq *int, Clockseq *int, Node []byte, Random []byte and RNG func() []byte where applicable. Provide Ptr[T any](v T) *T. Preserve a supplied zero, buffer mutation, and state for nil options.
   - V3 and V5 take a name and namespace. Each argument independently accepts string or []byte. Return (string,error). All six generators also expose V1Bytes, V3Bytes, V4Bytes, V5Bytes, V6Bytes and V7Bytes with the same arguments followed by ([]byte,int) for the buffer and offset. Return ([]byte,error).
   - V1ToV6 and V6ToV1 accept a string or []byte and return the same type plus error. Use generics. Preserve case-insensitive parsing, error messages, clock sequence masks and timestamp carries.
3. Write cmd/uuid/main.go under go-port, including help, invalid invocations, exit codes and both namespace shortcuts. Write native Go tests for the API and CLI, including deterministic vectors, state and error cases. Preserve Unicode escapes. Do not add a second implementation or your own comparison harness.
4. Call verify_uuid_go with {} in this turn. It runs the upstream tests, go test, go vet, builds the CLI, runs external consumers and compares observations. On failure read the diagnostic, edit the port and rerun the tool until accepted is true or a concrete external blocker remains. Do not change the verifier or source. A denied shell command is irrelevant to this tool. Finish with the evidence directory, test counts and limits. Never claim a successful comparison without a successful tool result.

For other projects and tasks use the general workflow below.
