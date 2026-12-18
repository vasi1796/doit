package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func sign(key, body string) string {
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write([]byte(body))
	return "sha256=" + hex.EncodeToString(mac.Sum(nil))
}

func TestHandleWebhook(t *testing.T) {
	testCases := []struct {
		name     string
		secret   string
		method   string
		body     string
		sig      string
		expected int
	}{
		{
			name:     "oversized body rejected even if signed prefix is valid",
			secret:   "test-key",
			method:   http.MethodPost,
			body:     strings.Repeat(" ", 1<<20) + "x",
			sig:      sign("test-key", strings.Repeat(" ", 1<<20)),
			expected: http.StatusRequestEntityTooLarge,
		},
		{
			name:     "blank secret disables webhook instead of crashing",
			secret:   "",
			method:   http.MethodPost,
			body:     `{"ref":"refs/heads/main"}`,
			sig:      sign("", `{"ref":"refs/heads/main"}`),
			expected: http.StatusServiceUnavailable,
		},
		{
			name:     "invalid signature rejected",
			secret:   "test-key",
			method:   http.MethodPost,
			body:     `{"ref":"refs/heads/main"}`,
			sig:      sign("wrong-key", `{"ref":"refs/heads/main"}`),
			expected: http.StatusForbidden,
		},
		{
			name:     "missing signature rejected",
			secret:   "test-key",
			method:   http.MethodPost,
			body:     `{"ref":"refs/heads/main"}`,
			sig:      "",
			expected: http.StatusForbidden,
		},
		{
			name:     "valid signature on non-main ref skipped",
			secret:   "test-key",
			method:   http.MethodPost,
			body:     `{"ref":"refs/heads/feature"}`,
			sig:      sign("test-key", `{"ref":"refs/heads/feature"}`),
			expected: http.StatusOK,
		},
		{
			name:     "non-POST rejected",
			secret:   "test-key",
			method:   http.MethodGet,
			body:     "",
			sig:      "",
			expected: http.StatusMethodNotAllowed,
		},
	}

	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			secret = tc.secret
			req := httptest.NewRequest(tc.method, "/deploy/webhook", strings.NewReader(tc.body))
			if tc.sig != "" {
				req.Header.Set("X-Hub-Signature-256", tc.sig)
			}
			rec := httptest.NewRecorder()

			handleWebhook(rec, req)

			if rec.Code != tc.expected {
				t.Errorf("status = %d, expected %d (body: %s)", rec.Code, tc.expected, rec.Body.String())
			}
		})
	}
}

func TestWorkerReplies(t *testing.T) {
	const body = `{"ref":"refs/heads/main","extra":"private"}`
	oldPath, oldSecret := socketPath, secret
	t.Cleanup(func() { socketPath, secret = oldPath, oldSecret })
	secret = "test-key"
	for _, tc := range []struct {
		name  string
		reply string
		want  int
	}{
		{"accepted", "A", 200},
		{"busy", "B", 409},
		{"unexpected", "?", 503},
		{"unavailable", "", 503},
	} {
		t.Run(tc.name, func(t *testing.T) {
			socketPath = t.TempDir() + "/s"
			done := make(chan error, 1)
			if tc.reply != "" {
				l, err := net.Listen("unix", socketPath)
				if err != nil {
					t.Fatal(err)
				}
				defer l.Close()
				go func() {
					c, err := l.Accept()
					if err != nil {
						done <- err
						return
					}
					defer c.Close()
					c.SetDeadline(time.Now().Add(3 * time.Second))
					if _, err = io.WriteString(c, tc.reply); err != nil {
						done <- err
						return
					}
					data, err := io.ReadAll(c)
					if len(data) > 0 {
						t.Errorf("receiver sent %d bytes", len(data))
					}
					done <- err
				}()
			}
			r := httptest.NewRequest(http.MethodPost, "/deploy/webhook", strings.NewReader(body))
			r.Header.Set("X-Hub-Signature-256", sign(secret, body))
			w := httptest.NewRecorder()
			handleWebhook(w, r)
			if w.Code != tc.want {
				t.Fatalf("got %d, want %d", w.Code, tc.want)
			}
			if tc.reply != "" {
				select {
				case err := <-done:
					if err != nil {
						t.Fatal(err)
					}
				case <-time.After(5 * time.Second):
					t.Fatal("worker did not receive connection")
				}
			}
		})
	}
}
