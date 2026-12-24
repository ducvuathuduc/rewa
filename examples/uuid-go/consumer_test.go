package main

import (
	"bytes"
	u "github.com/uuidjs/uuid/go-port"
	"testing"
)

func TestExportedConsumer(t *testing.T) {
	random := []byte{0xff, 0x42, 0x83, 9, 8, 7, 6, 5, 0xfc, 3, 2, 1, 2, 3, 4, 5}
	for _, which := range []int{1, 4, 6, 7} {
		calls := 0
		rng := func() []byte { calls++; return bytes.Clone(random) }
		var out string
		var err error
		switch which {
		case 1:
			out, err = u.V1(&u.Version1Options{Msecs: u.Ptr(int64(0)), RNG: rng})
		case 4:
			out, err = u.V4(&u.Version4Options{RNG: rng})
		case 6:
			out, err = u.V6(&u.Version6Options{Msecs: u.Ptr(int64(0)), RNG: rng})
		case 7:
			out, err = u.V7(&u.Version7Options{Msecs: u.Ptr(int64(0)), RNG: rng})
		}
		v, e := u.Version(out)
		if err != nil || e != nil || calls != 1 || v != which {
			t.Errorf("v%d: %s calls=%d err=%v %v", which, out, calls, err, e)
		}
	}
}

func TestBuffers(t *testing.T) {
	ns, err := u.Parse(u.DNS)
	if err != nil {
		t.Fatal(err)
	}
	for _, fn := range []func([]byte, int) ([]byte, error){
		func(b []byte, o int) ([]byte, error) { return u.V1Bytes(nil, b, o) },
		func(b []byte, o int) ([]byte, error) { return u.V3Bytes([]byte("foo"), ns, b, o) },
		func(b []byte, o int) ([]byte, error) { return u.V4Bytes(nil, b, o) },
		func(b []byte, o int) ([]byte, error) { return u.V5Bytes("foo", ns, b, o) },
		func(b []byte, o int) ([]byte, error) { return u.V6Bytes(nil, b, o) },
		func(b []byte, o int) ([]byte, error) { return u.V7Bytes(nil, b, o) },
	} {
		b := bytes.Repeat([]byte{0xee}, 20)
		for _, off := range []int{-1, 5} {
			if _, e := fn(b, off); e == nil {
				t.Error("accepted invalid offset")
			}
		}
		out, e := fn(b, 2)
		if e != nil || len(out) != 20 || &out[0] != &b[0] || b[0] != 0xee || b[1] != 0xee || b[18] != 0xee || b[19] != 0xee {
			t.Fatal("incorrect ownership or bounds", e)
		}
	}
	id, err := u.V1(nil)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := u.Parse(id)
	v6, err := u.V1ToV6(b)
	if err != nil {
		t.Fatal(err)
	}
	roundTrip, err := u.V6ToV1(v6)
	if err != nil || !bytes.Equal(roundTrip, b) {
		t.Error("conversion did not round-trip", err)
	}
}
func TestStatefulConsumer(t *testing.T) {
	prev := ""
	for i := 0; i < 1024; i++ {
		s, e := u.V7(nil)
		if e != nil || s <= prev {
			t.Fatalf("v7 non-monotonic at %d %s %s", i, prev, s)
		}
		prev = s
	}
}
