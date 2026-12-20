package useradmin

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"

	"golang.org/x/term"
)

func readPasswordInput(passwordStdin bool, promptText string) (string, error) {
	if passwordStdin {
		raw, err := io.ReadAll(os.Stdin)
		if err != nil {
			return "", err
		}
		return strings.TrimRight(string(raw), "\r\n"), nil
	}
	fd := int(os.Stdin.Fd())
	if term.IsTerminal(fd) {
		fmt.Fprint(os.Stderr, promptText)
		b1, err := term.ReadPassword(fd)
		fmt.Fprintln(os.Stderr)
		if err != nil {
			return "", err
		}
		fmt.Fprint(os.Stderr, "Confirm password: ")
		b2, err := term.ReadPassword(fd)
		fmt.Fprintln(os.Stderr)
		if err != nil {
			return "", err
		}
		if string(b1) != string(b2) {
			return "", newAdminErr("passwords do not match")
		}
		return string(b1), nil
	}
	scanner := bufio.NewScanner(os.Stdin)
	if scanner.Scan() {
		return strings.TrimRight(scanner.Text(), "\r\n"), nil
	}
	return "", newAdminErr("no password input read from stdin")
}

func restartDeskFlowService() {
	if strings.TrimSpace(os.Getenv("DESKFLOW_NO_SYSTEMCTL")) != "" {
		fmt.Println("Env file updated (skipped systemd reload).")
		return
	}
	if _, err := os.Stat("/.dockerenv"); err == nil {
		fmt.Println("Env file updated (container hot-reloads within a few seconds, or restart to apply immediately).")
		return
	}
	if _, err := exec.LookPath("systemctl"); err != nil {
		fmt.Println("Env file updated (systemctl unavailable; running server hot-reloads DESKFLOW_ENV_FILE automatically, otherwise restart manually).")
		return
	}
	cmd := exec.Command("systemctl", "--user", "restart", "desk-flow.service")
	if out, err := cmd.CombinedOutput(); err != nil {
		fmt.Fprintf(os.Stderr, "Warning: env file updated, but failed to restart desk-flow.service: %v (%s)\n", err, strings.TrimSpace(string(out)))
		return
	}
	fmt.Println("Restarted desk-flow.service; new configuration is active.")
}

// RunCLI executes `desk-flow user <subcommand> [args...]`.
func RunCLI(args []string) int {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" {
		fmt.Fprintln(os.Stderr, "Usage: desk-flow user <list|add|passwd|rename|rm> [flags] [args]")
		return 1
	}

	sub := args[0]
	envPath := ResolveDefaultEnvPath()
	jsonOut := false
	passwordStdin := false
	noRestart := false
	label := ""
	var positional []string

	for i := 1; i < len(args); i++ {
		arg := args[i]
		switch arg {
		case "--env":
			if i+1 < len(args) {
				i++
				envPath = args[i]
			}
		case "--label", "-l":
			if i+1 < len(args) {
				i++
				label = args[i]
			}
		case "--json":
			jsonOut = true
		case "--password-stdin":
			passwordStdin = true
		case "--no-restart":
			noRestart = true
		default:
			positional = append(positional, arg)
		}
	}

	switch sub {
	case "list":
		users, err := ListEnvUsers(envPath)
		if err != nil {
			fmt.Fprintln(os.Stderr, "error:", err)
			return 1
		}
		if jsonOut {
			b, _ := json.MarshalIndent(users, "", "  ")
			fmt.Println(string(b))
			return 0
		}
		if len(users) == 0 {
			fmt.Println("No users configured.")
			return 0
		}
		fmt.Printf("Configured %d user(s) (%s):\n", len(users), envPath)
		for _, u := range users {
			fmt.Printf("  - %-16s (%s)\n", u.ID, u.Label)
		}
		return 0

	case "add":
		if len(positional) < 1 {
			fmt.Fprintln(os.Stderr, "error: missing username argument")
			return 1
		}
		pass, err := readPasswordInput(passwordStdin, fmt.Sprintf("Password for %s (min %d chars): ", positional[0], MinPasswordLen))
		if err != nil {
			fmt.Fprintln(os.Stderr, "error:", err)
			return 1
		}
		u, err := AddEnvUser(envPath, positional[0], label, pass)
		if err != nil {
			fmt.Fprintln(os.Stderr, "error:", err)
			return 1
		}
		fmt.Printf("Added user %s (label: %s).\n", u.ID, u.Label)
		if !noRestart {
			restartDeskFlowService()
		}
		return 0

	case "passwd":
		if len(positional) < 1 {
			fmt.Fprintln(os.Stderr, "error: missing username argument")
			return 1
		}
		pass, err := readPasswordInput(passwordStdin, fmt.Sprintf("New password for %s (min %d chars): ", positional[0], MinPasswordLen))
		if err != nil {
			fmt.Fprintln(os.Stderr, "error:", err)
			return 1
		}
		u, err := UpdateEnvUserPassword(envPath, positional[0], pass)
		if err != nil {
			fmt.Fprintln(os.Stderr, "error:", err)
			return 1
		}
		fmt.Printf("Updated password for %s (existing sessions revoke on reload).\n", u.ID)
		if !noRestart {
			restartDeskFlowService()
		}
		return 0

	case "rename":
		if len(positional) < 2 {
			fmt.Fprintln(os.Stderr, "error: usage: desk-flow user rename <username> <new-label>")
			return 1
		}
		u, err := RenameEnvUserLabel(envPath, positional[0], positional[1])
		if err != nil {
			fmt.Fprintln(os.Stderr, "error:", err)
			return 1
		}
		fmt.Printf("Updated label for %s to %q.\n", u.ID, u.Label)
		if !noRestart {
			restartDeskFlowService()
		}
		return 0

	case "rm":
		if len(positional) < 1 {
			fmt.Fprintln(os.Stderr, "error: missing username argument")
			return 1
		}
		u, err := RemoveEnvUser(envPath, positional[0])
		if err != nil {
			fmt.Fprintln(os.Stderr, "error:", err)
			return 1
		}
		fmt.Printf("Removed user %s (on-disk workspace data preserved).\n", u.ID)
		if !noRestart {
			restartDeskFlowService()
		}
		return 0

	default:
		fmt.Fprintf(os.Stderr, "error: unknown subcommand %q\n", sub)
		return 1
	}
}
