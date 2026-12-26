package caseanything

import (
	"testing"

	"bench.local/g3-case/internal/jsval"
)

func TestShortExamples(t *testing.T) {
	cases := []struct {
		name string
		got  string
		want string
	}{
		{"camel", CamelCase("$catDog"), "catDog"},
		{"pascal", PascalCase("$catDog"), "CatDog"},
		{"kebab", KebabCase("$catDog"), "cat-dog"},
		{"snake", SnakeCase("$catDog"), "cat_dog"},
		{"constant", ConstantCase("$catDog"), "CAT_DOG"},
		{"ada", AdaCase("$catDog"), "Cat_Dog"},
		{"cobol", CobolCase("$catDog"), "CAT-DOG"},
		{"train", TrainCase("$catDog"), "Cat-Dog"},
		{"dot", DotNotation("$catDog"), "cat.Dog"},
		{"path", PathCase("$catDog"), "$cat/Dog"},
		{"space", SpaceCase("$catDog"), "$cat Dog"},
		{"capital", CapitalCase("$catDog"), "$Cat Dog"},
		{"upper", UpperCase("$catDog"), "$CAT DOG"},
		{"lower", LowerCase("$catDog"), "$cat dog"},
	}
	for _, c := range cases {
		if c.got != c.want {
			t.Errorf("%s = %q, want %q", c.name, c.got, c.want)
		}
	}
}

func TestOptionsAndConcat(t *testing.T) {
	keep := []any{"$"}
	opts := map[string]any{"keep": keep}
	if got := CamelCase("$cat-Dog!", &opts); got != "$catDog" {
		t.Errorf("keep camel = %q", got)
	}
	opts2 := map[string]any{"keepSpecialCharacters": true}
	if got := PathCase("$mesqueeb.BluesJazz@github.com", &opts2); got != "$mesqueeb/.Blues/Jazz/@github/.com" {
		t.Errorf("path keep = %q", got)
	}
	opts3 := map[string]any{"keep": []any{"&", "!"}}
	if got := KebabCase("Cats? & Dogs!", &opts3); got != "cats-&-dogs!" {
		t.Errorf("kebab keep2 = %q", got)
	}
	if got := CamelCase("QTableA"); got != "qTableA" {
		t.Errorf("QTableA camel = %q", got)
	}
	if got := CamelCase("ABCd"); got != "abCd" {
		t.Errorf("ABCd camel = %q", got)
	}
	if got := SpaceCase("Double  Rainbow"); got != "Double Rainbow" {
		t.Errorf("double space = %q", got)
	}
}

func TestUnicodeNormalization(t *testing.T) {
	nfc := "Ågård_î_garçons_Çafé"
	if got := CamelCase(nfc); got != "agardIGarconsCafe" {
		t.Errorf("nfc camel = %q", got)
	}
	nfk := "C\u0327afe\u0301A\u030ag\u030arda\u030ard"[:0] + "C\u0327afe\u0301A\u030aga\u030ard"
	if got := PascalCase(nfk); got != "CafeAgard" {
		t.Errorf("nfd pascal = %q", got)
	}
	if got := LowerCase("ΑΣ"); got != "ας" {
		t.Errorf("final sigma = %q", got)
	}
	if got := UpperCase("straße"); got != "STRA SSE" {
		t.Errorf("sharp s = %q", got)
	}
	if got := jsToUpper("straße"); got != "STRASSE" {
		t.Errorf("jsToUpper sharp s = %q", got)
	}
	if got := CapitalCase("\U00010428"); got != "\U00010428" {
		t.Errorf("astral capitalise = %q", got)
	}
	keepOpts := map[string]any{"keepSpecialCharacters": true}
	if got := PascalCase("\U00010428 x", &keepOpts); got != "\U00010428X" {
		t.Errorf("astral pascal = %q", got)
	}
}

func TestErrors(t *testing.T) {
	defer func() {
		r := recover()
		je, ok := r.(*jsval.JSError)
		if !ok || je.Type != "TypeError" || je.Message != "keep.join is not a function" {
			t.Fatalf("unexpected panic: %#v", r)
		}
	}()
	opts := map[string]any{"keep": true}
	_ = CamelCase("!!!", &opts)
}
