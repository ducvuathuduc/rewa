package ported

// ValueError says that an argument has a wrong value.
type ValueError struct{ Text string }

func (e ValueError) Error() string { return e.Text }

// SplitBill gives the shares in cents. The first people pay one cent more when it does not divide.
func SplitBill(total int64, people int64) ([]int64, error) {
	if people == 0 {
		return []int64{}, nil
	}
	if people < 1 || people > 50 {
		return nil, ValueError{"people must be between 1 and 50"}
	}
	share, rest := total/people, total%people
	if rest < 0 {
		share, rest = share-1, rest+people
	}
	shares := make([]int64, people)
	for i := range shares {
		shares[i] = share
		if int64(i) < rest {
			shares[i]++
		}
	}
	return shares, nil
}
