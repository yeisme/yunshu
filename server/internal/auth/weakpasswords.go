package auth

import (
	"bufio"
	"bytes"
	"compress/gzip"
	_ "embed"
	"strings"
	"sync"
	"unicode/utf8"
)

//go:embed weak_passwords_10k.txt.gz
var weakPasswordsGzip []byte

var (
	weakOnce sync.Once
	weakSet  map[string]struct{}
)

func loadWeakPasswords() map[string]struct{} {
	weakOnce.Do(func() {
		set := make(map[string]struct{}, 10000)
		gz, err := gzip.NewReader(bytes.NewReader(weakPasswordsGzip))
		if err != nil {
			panic("auth: corrupted embedded weak password dictionary: " + err.Error())
		}
		defer gz.Close()

		scanner := bufio.NewScanner(gz)
		for scanner.Scan() {
			w := strings.ToLower(strings.TrimSpace(scanner.Text()))
			if w != "" {
				set[w] = struct{}{}
			}
		}
		if err := scanner.Err(); err != nil {
			panic("auth: failed reading weak password dictionary: " + err.Error())
		}
		weakSet = set
	})
	return weakSet
}

// WeakPasswordDictSize returns the number of entries in the embedded weak password dictionary.
func WeakPasswordDictSize() int {
	return len(loadWeakPasswords())
}

// ValidatePassword enforces minimum length (>=10 runes), bcrypt max length (<=72 bytes),
// top-10k weak password dictionary check, trivial repetition/sequence checks,
// and prevents passwords that embed the user's email or email local part.
func ValidatePassword(password, normalizedEmail string) error {
	if utf8.RuneCountInString(password) < MinPasswordLength {
		return ErrWeakPassword("password must be at least 10 characters")
	}
	if len(password) > MaxPasswordBytes {
		return ErrPasswordTooLong("password exceeds 72-byte bcrypt limit")
	}

	lower := strings.ToLower(strings.TrimSpace(password))
	if _, found := loadWeakPasswords()[lower]; found {
		return ErrWeakPassword("password appears in common weak-password dictionary")
	}
	if isAllSameRune(lower) {
		return ErrWeakPassword("password cannot consist of a single repeated character")
	}
	if isSequentialASCII(lower) {
		return ErrWeakPassword("password cannot be a trivial sequential pattern")
	}

	if normalizedEmail != "" {
		if strings.Contains(lower, normalizedEmail) {
			return ErrWeakPassword("password must not contain your email address")
		}
		if at := strings.IndexByte(normalizedEmail, '@'); at >= 4 {
			local := normalizedEmail[:at]
			if strings.Contains(lower, local) {
				return ErrWeakPassword("password must not contain your email username")
			}
		}
	}
	return nil
}

func isAllSameRune(s string) bool {
	var first rune
	for i, r := range s {
		if i == 0 {
			first = r
			continue
		}
		if r != first {
			return false
		}
	}
	return len(s) > 0
}

func isSequentialASCII(s string) bool {
	if len(s) < 4 {
		return false
	}
	asc, desc := true, true
	for i := 1; i < len(s); i++ {
		if s[i] != s[i-1]+1 {
			asc = false
		}
		if s[i] != s[i-1]-1 {
			desc = false
		}
	}
	return asc || desc
}
