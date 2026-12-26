package sample

import (
	"errors"
	"reflect"
	"testing"
)

func ptr[T any](v T) *T { return &v }

func TestSlug(t *testing.T) {
	tests := []struct {
		name  string
		title string
		max   *float64
		want  string
	}{
		{"plain", "Hello, World!", nil, "hello-world"},
		{name: "cut", title: "Port to Any Language", max: ptr(9.0), want: "port-to-a"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := Slug(tt.title, tt.max); got != tt.want {
				t.Errorf("Slug() = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestSample(t *testing.T) {
	if got := *Median([]float64{3, 1, 2}); got != 2 {
		t.Error(got)
	}
	if got := WordCount("to be or not to be"); got["to"] != 2 {
		t.Error(got)
	}
	if got, err := ParseRange("10-20"); err != nil || got != (Range{10, 20}) {
		t.Error(got, err)
	}
	var range_ *RangeError
	if _, err := ParseRange("20-10"); !errors.As(err, &range_) {
		t.Error(err)
	}
	if _, err := ParseRange("ten"); !errors.Is(err, ErrValue) {
		t.Error(err)
	}
	if got := Total([]Line{{Name: "pen", Quantity: 2, Price: 1.5}}, ptr(0.1)); got != 2.7 {
		t.Error(got)
	}
	if got, _ := Chunk([]string{"a", "b", "c"}, 2); !reflect.DeepEqual(got, [][]string{{"a", "b"}, {"c"}}) {
		t.Error(got)
	}
	if got := *Initials(ptr("Ada Lovelace")); got != "AL" {
		t.Error(got)
	}
	if got := DigitSum(-1234); got != 10 {
		t.Error(got)
	}
}
