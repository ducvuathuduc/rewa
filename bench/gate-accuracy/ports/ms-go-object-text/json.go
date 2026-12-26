package ms

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"unicode/utf8"
)

// JSONStringify implements JSON.stringify for the dynamic value model used by the driver.
// A top-level undefined serializes to "undefined" (as in template interpolation).
func JSONStringify(v any) (string, error) {
	return stringify(v, true)
}

func stringify(v any, top bool) (string, error) {
	switch x := v.(type) {
	case Undefined:
		if top {
			return "undefined", nil
		}
		return "null", nil
	case nil:
		return "null", nil
	case bool:
		if x {
			return "true", nil
		}
		return "false", nil
	case float64:
		if math.IsNaN(x) || math.IsInf(x, 0) {
			return "null", nil
		}
		if x == 0 {
			return "0", nil
		}
		return NumberToString(x), nil
	case string:
		return quoteJSON(x), nil
	case BigInt:
		return "", bigIntStringifyError()
	case []any:
		var b strings.Builder
		b.WriteByte('[')
		for i, e := range x {
			if i > 0 {
				b.WriteByte(',')
			}
			if _, isUndef := e.(Undefined); isUndef {
				b.WriteString("null")
				continue
			}
			s, err := stringify(e, false)
			if err != nil {
				return "", err
			}
			b.WriteString(s)
		}
		b.WriteByte(']')
		return b.String(), nil
	case *JsObject:
		return stringifyObject(x)
	}
	return "", newTypeError("JSON.stringify unsupported value")
}

func stringifyObject(o *JsObject) (string, error) {
	type idxEntry struct {
		k string
		n uint64
	}
	var idx []idxEntry
	var strKeys []string
	seen := make(map[string]bool, len(o.Keys))
	for _, k := range o.Keys {
		if seen[k] {
			continue
		}
		seen[k] = true
		if n, ok := arrayIndex(k); ok {
			idx = append(idx, idxEntry{k, n})
		} else {
			strKeys = append(strKeys, k)
		}
	}
	sort.Slice(idx, func(i, j int) bool { return idx[i].n < idx[j].n })

	var b strings.Builder
	b.WriteByte('{')
	first := true
	emit := func(k string) error {
		v, _ := o.Get(k)
		if _, isUndef := v.(Undefined); isUndef {
			return nil
		}
		s, err := stringify(v, false)
		if err != nil {
			return err
		}
		if !first {
			b.WriteByte(',')
		}
		first = false
		b.WriteString(quoteJSON(k))
		b.WriteByte(':')
		b.WriteString(s)
		return nil
	}
	for _, e := range idx {
		if err := emit(e.k); err != nil {
			return "", err
		}
	}
	for _, k := range strKeys {
		if err := emit(k); err != nil {
			return "", err
		}
	}
	b.WriteByte('}')
	return b.String(), nil
}

func arrayIndex(k string) (uint64, bool) {
	if len(k) == 0 || len(k) > 10 {
		return 0, false
	}
	if k[0] == '0' && len(k) > 1 {
		return 0, false
	}
	var n uint64
	for i := 0; i < len(k); i++ {
		c := k[i]
		if c < '0' || c > '9' {
			return 0, false
		}
		n = n*10 + uint64(c-'0')
	}
	if n >= 4294967295 {
		return 0, false
	}
	return n, true
}

// decodeWTF8 decodes one code unit/rune, accepting WTF-8 encoded lone surrogates.
func decodeWTF8(s string, i int) (rune, int) {
	c := s[i]
	if c < 0x80 {
		return rune(c), 1
	}
	if c == 0xED && i+2 < len(s) {
		b1, b2 := s[i+1], s[i+2]
		if b1 >= 0xA0 && b1 <= 0xBF && b2 >= 0x80 && b2 <= 0xBF {
			cp := rune(c&0x0F)<<12 | rune(b1&0x3F)<<6 | rune(b2&0x3F)
			return cp, 3
		}
	}
	return utf8.DecodeRuneInString(s[i:])
}

func quoteJSON(s string) string {
	var b strings.Builder
	b.Grow(len(s) + 2)
	b.WriteByte('"')
	for i := 0; i < len(s); {
		r, size := decodeWTF8(s, i)
		switch r {
		case '"':
			b.WriteString(`\"`)
		case '\\':
			b.WriteString(`\\`)
		case '\b':
			b.WriteString(`\b`)
		case '\f':
			b.WriteString(`\f`)
		case '\n':
			b.WriteString(`\n`)
		case '\r':
			b.WriteString(`\r`)
		case '\t':
			b.WriteString(`\t`)
		default:
			if r < 0x20 || (r >= 0xD800 && r <= 0xDFFF) {
				b.WriteString(fmt.Sprintf(`\u%04x`, r))
			} else if r == utf8.RuneError && size == 1 {
				b.WriteRune(utf8.RuneError)
			} else {
				b.WriteString(s[i : i+size])
			}
		}
		i += size
	}
	b.WriteByte('"')
	return b.String()
}
