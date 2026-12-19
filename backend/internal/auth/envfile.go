package auth

import (
	"os"
	"strings"
)

func unquoteEnvValue(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if len(trimmed) >= 2 {
		if (trimmed[0] == '\'' && trimmed[len(trimmed)-1] == '\'') ||
			(trimmed[0] == '"' && trimmed[len(trimmed)-1] == '"') {
			return trimmed[1 : len(trimmed)-1]
		}
	}
	return trimmed
}

// ParseEnvContent parses KEY=VALUE lines (ignoring blank lines and # comments).
func ParseEnvContent(content string) map[string]string {
	out := make(map[string]string)
	normalized := strings.ReplaceAll(content, "\r\n", "\n")
	for _, line := range strings.Split(normalized, "\n") {
		trimmedLeft := strings.TrimLeft(line, " \t")
		if trimmedLeft == "" || strings.HasPrefix(trimmedLeft, "#") {
			continue
		}
		if strings.HasPrefix(trimmedLeft, "export ") {
			trimmedLeft = strings.TrimLeft(strings.TrimPrefix(trimmedLeft, "export "), " \t")
		}
		eq := strings.IndexByte(trimmedLeft, '=')
		if eq <= 0 {
			continue
		}
		key := strings.TrimSpace(trimmedLeft[:eq])
		if key == "" {
			continue
		}
		out[key] = unquoteEnvValue(trimmedLeft[eq+1:])
	}
	return out
}

// ReadEnvFile reads and parses a 0600 env file; missing files return an empty map without error.
func ReadEnvFile(envPath string) (map[string]string, error) {
	if strings.TrimSpace(envPath) == "" {
		return nil, nil
	}
	b, err := os.ReadFile(envPath)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	return ParseEnvContent(string(b)), nil
}

// LoadConfigFromEnvFile loads Config preferring keys present in envPath and falling back to envLookup.
func LoadConfigFromEnvFile(envPath string, envLookup func(string) string) (Config, error) {
	if envLookup == nil {
		envLookup = os.Getenv
	}
	fileVars, err := ReadEnvFile(envPath)
	if err != nil {
		return Config{}, err
	}
	return LoadConfigFromEnv(func(key string) string {
		if v, ok := fileVars[key]; ok {
			return v
		}
		return envLookup(key)
	}), nil
}
