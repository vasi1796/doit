//go:build integration

// Package testenv reads the targets for destructive integration tests.
package testenv

import (
	"os"
	"strings"
	"testing"
)

// Require fails before setup can truncate tables or consume a shared queue.
func Require(t testing.TB, name string) string {
	t.Helper()
	value := os.Getenv(name)
	if strings.TrimSpace(value) == "" {
		t.Fatalf("set %s to a disposable service before running integration tests", name)
	}
	return value
}
