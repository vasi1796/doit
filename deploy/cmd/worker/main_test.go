package main

import (
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestWorkerCoalescesOverlappingPushes(t *testing.T) {
	path := t.TempDir() + "/s"
	listener, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	release := make(chan struct{})
	defer close(release)
	started := make(chan struct{}, 2)
	stopped := make(chan error, 1)
	var active, runs atomic.Int32
	var overlap atomic.Bool
	go func() {
		stopped <- acceptRequests(listener, func() {
			if active.Add(1) != 1 {
				overlap.Store(true)
			}
			defer active.Add(-1)
			if runs.Add(1) <= 2 {
				started <- struct{}{}
				<-release
			}
		})
	}()

	push := func() {
		t.Helper()
		conn, err := net.DialTimeout("unix", path, time.Second)
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close()
		conn.SetReadDeadline(time.Now().Add(3 * time.Second))
		reply, err := io.ReadAll(conn)
		if err != nil || string(reply) != "A" {
			t.Fatalf("reply %q, want acceptance, error %v", reply, err)
		}
	}

	push()
	// Hold the first deployment and then its follow-up. Each burst must
	// schedule one more run, even when the previous run has not returned.
	for run := 1; run <= 2; run++ {
		select {
		case <-started:
		case <-time.After(3 * time.Second):
			t.Fatalf("deployment %d did not start", run)
		}
		for range 5 {
			push()
		}
		release <- struct{}{}
	}
	listener.Close()
	select {
	case <-stopped:
	case <-time.After(3 * time.Second):
		t.Fatal("worker did not drain pending deployment")
	}
	if overlap.Load() || runs.Load() != 3 {
		t.Fatalf("got %d deployments, overlap=%v, want three serial runs", runs.Load(), overlap.Load())
	}
}

// Use a local origin and a recording CLI. No Docker daemon or network is needed.
func TestDeployMain(t *testing.T) {
	root := t.TempDir()
	origin := filepath.Join(root, "origin")
	repo := filepath.Join(root, "checkout")
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	git := func(dir string, args ...string) string {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-c", "user.name=Test", "-c", "user.email=test@example.invalid"}, args...)...)
		cmd.Dir = dir
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v: %s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	git(root, "init", "-b", "main", origin)
	git(origin, "commit", "--allow-empty", "-m", "initial")
	git(root, "clone", origin, repo)
	git(origin, "commit", "--allow-empty", "-m", "release")
	t.Setenv("PATH", root+string(os.PathListSeparator)+os.Getenv("PATH"))
	logPath := filepath.Join(root, "calls")
	t.Setenv("TEST_LOG", logPath)
	if err := os.WriteFile(filepath.Join(root, "docker"), []byte("#!/bin/sh\necho \"$*\" >> \"$TEST_LOG\"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := deployMain(t.Context(), repo); err != nil {
		t.Fatal(err)
	}
	if git(repo, "rev-parse", "HEAD") != git(origin, "rev-parse", "HEAD") {
		t.Fatal("failed to fast-forward to main")
	}
	calls, err := os.ReadFile(logPath)
	if err != nil {
		t.Fatal(err)
	}
	prefix := "compose -p doit -f " + repo + "/docker-compose.yml "
	services := "doit-api web-build worker worker-recurring worker-reminder\n"
	want := prefix + "build " + services + "rm -f doit-web-build\n" + prefix + "up -d --no-deps " + services
	if string(calls) != want {
		t.Fatalf("unexpected commands: %s", calls)
	}
	if err := os.Remove(logPath); err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct {
		name string
		args []string
	}{
		{"wrong branch", []string{"switch", "-c", "other"}},
		{"local commit", []string{"commit", "--allow-empty", "-m", "local"}},
		{"tracked changes", []string{"add", "local.txt"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			git(repo, "switch", "main")
			git(repo, "reset", "--hard", "origin/main")
			if err := os.WriteFile(filepath.Join(repo, "local.txt"), []byte("local"), 0600); err != nil {
				t.Fatal(err)
			}
			git(repo, tc.args...)
			if err := deployMain(t.Context(), repo); err == nil {
				t.Fatal("accepted unsafe checkout")
			}
			if _, err := os.Stat(logPath); !os.IsNotExist(err) {
				t.Fatal("invoked Docker for unsafe checkout")
			}
		})
	}
}
