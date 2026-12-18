// The webhook receiver has no checkout, Docker access or command runner.
package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"strings"
	"time"
)

var (
	secret     string
	socketPath = "/run/deploy/request.sock"
)

func main() {
	secret = os.Getenv("DEPLOY_WEBHOOK_SECRET")
	if secret == "" {
		slog.Info("auto-deploy disabled")
	}

	port := os.Getenv("WEBHOOK_PORT")
	if port == "" {
		port = "9000"
	}

	http.HandleFunc("/deploy/webhook", handleWebhook)
	http.HandleFunc("/deploy/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})

	server := &http.Server{
		Addr:              ":" + port,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      20 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	if err := server.ListenAndServe(); err != nil {
		slog.Error("webhook server stopped", "error", err)
		os.Exit(1)
	}
}

func handleWebhook(w http.ResponseWriter, r *http.Request) {
	if secret == "" {
		http.Error(w, "auto-deploy disabled: DEPLOY_WEBHOOK_SECRET is not set", http.StatusServiceUnavailable)
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
	if err != nil {
		if _, tooLarge := err.(*http.MaxBytesError); tooLarge {
			http.Error(w, "payload too large", http.StatusRequestEntityTooLarge)
			return
		}
		http.Error(w, "failed to read body", http.StatusBadRequest)
		return
	}

	// Verify HMAC-SHA256
	sigHeader := r.Header.Get("X-Hub-Signature-256")
	if !verifySignature(body, sigHeader) {
		http.Error(w, "invalid signature", http.StatusForbidden)
		return
	}

	// Only deploy on pushes to main
	var payload struct {
		Ref string `json:"ref"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		http.Error(w, "invalid payload", http.StatusBadRequest)
		return
	}

	if payload.Ref != "refs/heads/main" {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"status":"skipped","reason":"not main branch"}`)
		return
	}

	status, err := requestDeploy(socketPath)
	if err != nil {
		slog.Error("deployment request failed", "error", err)
		http.Error(w, "deployment worker unavailable", http.StatusServiceUnavailable)
		return
	}
	if status == 'B' {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusConflict)
		fmt.Fprintf(w, `{"status":"skipped","reason":"deploy already in progress"}`)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	fmt.Fprintf(w, `{"status":"deploying"}`)
}

// Connecting is the entire request. No webhook data crosses this boundary.
func requestDeploy(path string) (byte, error) {
	deadline := time.Now().Add(3 * time.Second)
	conn, err := net.DialTimeout("unix", path, time.Until(deadline))
	if err != nil {
		return 0, fmt.Errorf("connect to worker: %w", err)
	}
	defer conn.Close()
	if err := conn.SetReadDeadline(deadline); err != nil {
		return 0, fmt.Errorf("set worker deadline: %w", err)
	}
	var reply [1]byte
	if _, err := io.ReadFull(conn, reply[:]); err != nil {
		return 0, fmt.Errorf("read worker reply: %w", err)
	}
	if reply[0] != 'A' && reply[0] != 'B' {
		return 0, fmt.Errorf("unexpected worker reply")
	}
	return reply[0], nil
}

func verifySignature(body []byte, sigHeader string) bool {
	if sigHeader == "" {
		return false
	}
	prefix := "sha256="
	if !strings.HasPrefix(sigHeader, prefix) {
		return false
	}
	sig, err := hex.DecodeString(sigHeader[len(prefix):])
	if err != nil {
		return false
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(body)
	return hmac.Equal(sig, mac.Sum(nil))
}
