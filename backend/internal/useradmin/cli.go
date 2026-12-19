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
		fmt.Fprint(os.Stderr, "再次确认密码: ")
		b2, err := term.ReadPassword(fd)
		fmt.Fprintln(os.Stderr)
		if err != nil {
			return "", err
		}
		if string(b1) != string(b2) {
			return "", newAdminErr("两次输入的密码不一致")
		}
		return string(b1), nil
	}
	scanner := bufio.NewScanner(os.Stdin)
	if scanner.Scan() {
		return strings.TrimRight(scanner.Text(), "\r\n"), nil
	}
	return "", newAdminErr("未读取到密码输入")
}

func restartDeskFlowService() {
	if strings.TrimSpace(os.Getenv("DESKFLOW_NO_SYSTEMCTL")) != "" {
		fmt.Println("密钥文件已更新（已跳过 systemd 重载）。")
		return
	}
	if _, err := os.Stat("/.dockerenv"); err == nil {
		fmt.Println("密钥文件已更新（容器服务将在数秒内自动热加载，或可重启容器立即生效）。")
		return
	}
	if _, err := exec.LookPath("systemctl"); err != nil {
		fmt.Println("密钥文件已更新（当前环境无 systemctl，若服务启用了 DESKFLOW_ENV_FILE 将自动热加载，否则请重启服务生效）。")
		return
	}
	cmd := exec.Command("systemctl", "--user", "restart", "desk-flow.service")
	if out, err := cmd.CombinedOutput(); err != nil {
		fmt.Fprintf(os.Stderr, "警告：密钥文件已更新，但重启 desk-flow.service 失败：%v (%s)\n", err, strings.TrimSpace(string(out)))
		return
	}
	fmt.Println("已重启 desk-flow.service，新配置已生效。")
}

// RunCLI executes `desk-flow user <subcommand> [args...]`.
func RunCLI(args []string) int {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" {
		fmt.Fprintln(os.Stderr, "用法: desk-flow user <list|add|passwd|rename|rm> [参数]")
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
			fmt.Fprintln(os.Stderr, "错误：", err)
			return 1
		}
		if jsonOut {
			b, _ := json.MarshalIndent(users, "", "  ")
			fmt.Println(string(b))
			return 0
		}
		if len(users) == 0 {
			fmt.Println("当前未配置任何账号。")
			return 0
		}
		fmt.Printf("已配置 %d 个账号（%s）：\n", len(users), envPath)
		for _, u := range users {
			fmt.Printf("  - %-16s (%s)\n", u.ID, u.Label)
		}
		return 0

	case "add":
		if len(positional) < 1 {
			fmt.Fprintln(os.Stderr, "错误：缺少账号参数")
			return 1
		}
		pass, err := readPasswordInput(passwordStdin, fmt.Sprintf("为账号 %s 设置密码（至少 %d 位）: ", positional[0], MinPasswordLen))
		if err != nil {
			fmt.Fprintln(os.Stderr, "错误：", err)
			return 1
		}
		u, err := AddEnvUser(envPath, positional[0], label, pass)
		if err != nil {
			fmt.Fprintln(os.Stderr, "错误：", err)
			return 1
		}
		fmt.Printf("已新增账号 %s（显示名：%s）。\n", u.ID, u.Label)
		if !noRestart {
			restartDeskFlowService()
		}
		return 0

	case "passwd":
		if len(positional) < 1 {
			fmt.Fprintln(os.Stderr, "错误：缺少账号参数")
			return 1
		}
		pass, err := readPasswordInput(passwordStdin, fmt.Sprintf("为账号 %s 输入新密码（至少 %d 位）: ", positional[0], MinPasswordLen))
		if err != nil {
			fmt.Fprintln(os.Stderr, "错误：", err)
			return 1
		}
		u, err := UpdateEnvUserPassword(envPath, positional[0], pass)
		if err != nil {
			fmt.Fprintln(os.Stderr, "错误：", err)
			return 1
		}
		fmt.Printf("已更新账号 %s 密码（旧设备会话将在服务重载后吊销）。\n", u.ID)
		if !noRestart {
			restartDeskFlowService()
		}
		return 0

	case "rename":
		if len(positional) < 2 {
			fmt.Fprintln(os.Stderr, "错误：用法 desk-flow user rename <账号> <新显示名>")
			return 1
		}
		u, err := RenameEnvUserLabel(envPath, positional[0], positional[1])
		if err != nil {
			fmt.Fprintln(os.Stderr, "错误：", err)
			return 1
		}
		fmt.Printf("已将账号 %s 显示名更新为「%s」。\n", u.ID, u.Label)
		if !noRestart {
			restartDeskFlowService()
		}
		return 0

	case "rm":
		if len(positional) < 1 {
			fmt.Fprintln(os.Stderr, "错误：缺少账号参数")
			return 1
		}
		u, err := RemoveEnvUser(envPath, positional[0])
		if err != nil {
			fmt.Fprintln(os.Stderr, "错误：", err)
			return 1
		}
		fmt.Printf("已移除账号 %s（磁盘数据目录已保留）。\n", u.ID)
		if !noRestart {
			restartDeskFlowService()
		}
		return 0

	default:
		fmt.Fprintf(os.Stderr, "错误：未知子命令 %q\n", sub)
		return 1
	}
}
