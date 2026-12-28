package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"
)

const socketPath = "/run/deploy/request.sock"

func main() {
	if os.Getenv("DEPLOY_ENABLED") != "true" {
		slog.Info("auto-deploy disabled")
		ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
		defer stop()
		<-ctx.Done()
		return
	}
	timeout, err := time.ParseDuration(os.Getenv("DEPLOY_TIMEOUT"))
	if err != nil || timeout <= 0 {
		slog.Error("DEPLOY_TIMEOUT must be a positive duration")
		os.Exit(1)
	}
	if err := serve(socketPath, func() { runDeploy(timeout) }); err != nil {
		slog.Error("deployment worker stopped", "error", err)
		os.Exit(1)
	}
}

func serve(path string, deploy func()) error {
	// Only the worker can write this directory. Recover after an unclean exit.
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("remove stale socket: %w", err)
	}
	listener, err := net.Listen("unix", path)
	if err != nil {
		return fmt.Errorf("listen on deployment socket: %w", err)
	}
	defer listener.Close()
	if err := os.Chmod(path, 0600); err != nil {
		return fmt.Errorf("restrict deployment socket: %w", err)
	}
	return acceptRequests(listener, deploy)
}

func acceptRequests(listener net.Listener, deploy func()) error {
	// Each run fetches main afresh. One pending signal covers every push
	// before the next run starts, including pushes during a failed build.
	pending := make(chan struct{}, 1)
	var worker sync.WaitGroup
	worker.Go(func() {
		for range pending {
			deploy()
		}
	})
	defer worker.Wait()
	defer close(pending)

	for {
		conn, err := listener.Accept()
		if err != nil {
			return fmt.Errorf("accept deployment: %w", err)
		}
		// Never read from the receiver. A compromised receiver can only
		// schedule the same fixed operation as a signed push.
		select {
		case pending <- struct{}{}:
		default:
			// A run that has not yet fetched main is already queued.
		}
		_ = conn.SetWriteDeadline(time.Now().Add(time.Second))
		_, _ = conn.Write([]byte{'A'})
		conn.Close()
	}
}

func runDeploy(timeout time.Duration) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	if err := deployMain(ctx, "/repo"); err != nil {
		slog.Error("deployment failed", "error", err)
		return
	}
	slog.Info("deployment completed")
}

func deployMain(ctx context.Context, repoDir string) error {
	composeFile := repoDir + "/docker-compose.yml"
	// The repo is mounted at /repo inside the deployer, so compose derives
	// project name "repo". We must set it to "doit" to match the host.
	projectName := "doit"

	// Never log Git or Compose output. It can include authenticated URLs
	// and environment values. Keep credentials out of process arguments.
	command := func(name string, args ...string) *exec.Cmd {
		cmd := exec.CommandContext(ctx, name, args...)
		cmd.Dir = repoDir
		return cmd
	}
	branch, err := command("git", "symbolic-ref", "--short", "HEAD").Output()
	if err != nil || strings.TrimSpace(string(branch)) != "main" {
		return errors.New("deployment requires a main checkout")
	}
	for _, args := range [][]string{
		{"diff", "--quiet", "HEAD", "--"},
		{"fetch", "origin", "refs/heads/main"},
		{"merge-base", "--is-ancestor", "HEAD", "FETCH_HEAD"},
		{"merge", "--ff-only", "FETCH_HEAD"},
	} {
		if err := command("git", args...).Run(); err != nil {
			return fmt.Errorf("git %s: %w", args[0], err)
		}
	}

	// Step 1: Build images without touching running containers.
	services := []string{
		"doit-api", "web-build", "worker", "worker-recurring", "worker-reminder",
	}
	buildArgs := append([]string{"compose", "-p", projectName, "-f", composeFile, "build"}, services...)
	if err := command("docker", buildArgs...).Run(); err != nil {
		return fmt.Errorf("build app services: %w", err)
	}
	slog.Info("built app services")

	// Step 2: Remove the one-shot web-build container (it's always stopped
	// and blocks recreation). Other containers are left running.
	if err := command("docker", "rm", "-f", "doit-web-build").Run(); err != nil {
		slog.Warn("could not remove previous web build", "error", err)
	}

	// Step 3: Bring up only the app services we built. Infra services
	// (postgres, rabbitmq, caddy) are already running and use host bind
	// mounts (e.g. Caddyfile) that aren't available inside the deployer.
	upArgs := append([]string{"compose", "-p", projectName, "-f", composeFile, "up", "-d", "--no-deps"}, services...)
	if err := command("docker", upArgs...).Run(); err != nil {
		return fmt.Errorf("start app services: %w", err)
	}
	return nil
}
