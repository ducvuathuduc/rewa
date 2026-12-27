package ported

import "encoding/json"

type Profile struct {
	Name  string   `json:"name"`
	Email *string  `json:"email"`
	Age   *float64 `json:"age"`
}

// Field is a field of a patch: not there, null (Value is nil) or a value.
type Field[T any] struct {
	Set   bool
	Value *T
}

func (f *Field[T]) UnmarshalJSON(data []byte) error {
	f.Set = true
	return json.Unmarshal(data, &f.Value)
}

type Patch struct {
	Name  *string        `json:"name,omitempty"`
	Email Field[string]  `json:"email"`
	Age   Field[float64] `json:"age"`
}

// ApplyPatch gives the profile after an edit. A field that is not in the patch stays, and null clears it.
func ApplyPatch(profile Profile, patch Patch) Profile {
	if patch.Name != nil && *patch.Name != "" {
		profile.Name = *patch.Name
	}
	if patch.Email.Set && (patch.Email.Value == nil || *patch.Email.Value != "") {
		profile.Email = patch.Email.Value
	}
	if patch.Age.Set && (patch.Age.Value == nil || *patch.Age.Value != 0) {
		profile.Age = patch.Age.Value
	}
	return profile
}
