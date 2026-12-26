package jsval

// Undefined represents JavaScript's undefined value inside decoded dynamic values.
type Undefined struct{}

// Undef is the singleton undefined value.
var Undef = Undefined{}

// IsUndefined reports whether v is JavaScript undefined.
func IsUndefined(v any) bool {
	_, ok := v.(Undefined)
	return ok
}

// BigInt represents a JavaScript BigInt value as its decimal string.
type BigInt string

// JSError carries a JavaScript exception constructor name and message.
type JSError struct {
	Type    string
	Message string
}

func (e *JSError) Error() string { return e.Message }

func NewTypeError(msg string) *JSError {
	return &JSError{Type: "TypeError", Message: msg}
}

func NewSyntaxError(msg string) *JSError {
	return &JSError{Type: "SyntaxError", Message: msg}
}
