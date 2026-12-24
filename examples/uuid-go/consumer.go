package main

import (
	"encoding/json"
	u "github.com/uuidjs/uuid/go-port"
	"os"
)

type Input struct {
	API  string
	ID   string
	Args []json.RawMessage
}

func get[T any](j json.RawMessage) T {
	var v T
	if err := json.Unmarshal(j, &v); err != nil {
		panic(err)
	}
	return v
}

func call(i Input) (any, error) {
	a := i.Args
	switch i.API {
	case "NIL":
		return u.NIL, nil
	case "MAX":
		return u.MAX, nil
	case "validate":
		return u.Validate(get[string](a[0])), nil
	case "parse":
		return u.Parse(get[string](a[0]))
	case "version":
		return u.Version(get[string](a[0]))
	case "stringify":
		return u.Stringify(get[[]byte](a[0]), get[int](a[1]))
	case "v3":
		return u.V3(get[string](a[0]), get[string](a[1]))
	case "v5":
		return u.V5(get[string](a[0]), get[string](a[1]))
	case "v1ToV6":
		return u.V1ToV6(get[string](a[0]))
	case "v6ToV1":
		return u.V6ToV1(get[string](a[0]))
	case "v1":
		return u.V1(get[*u.Version1Options](a[0]))
	case "v4":
		return u.V4(get[*u.Version4Options](a[0]))
	case "v6":
		return u.V6(get[*u.Version6Options](a[0]))
	case "v7":
		return u.V7(get[*u.Version7Options](a[0]))
	}
	panic(i.API)
}

func main() {
	var inputs []Input
	if e := json.NewDecoder(os.Stdin).Decode(&inputs); e != nil {
		panic(e)
	}
	var result []map[string]any
	for _, i := range inputs {
		v, e := call(i)
		if e != nil {
			v = map[string]string{"error": e.Error()}
		} else if b, ok := v.([]byte); ok {
			l := make([]int, len(b))
			for j := range b {
				l[j] = int(b[j])
			}
			v = l
		}
		result = append(result, map[string]any{"api": i.API, "id": i.ID, "value": v})
	}
	if e := json.NewEncoder(os.Stdout).Encode(result); e != nil {
		panic(e)
	}
}
